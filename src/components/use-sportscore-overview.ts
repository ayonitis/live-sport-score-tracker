"use client";

import { useEffect, useRef, useState } from "react";
import type { SportScoreFeed } from "@/lib/sportscore-feed";

const freshnessWindowMs = 120_000;

function useDeadlineElapsed(deadline: number | null): boolean {
  const [elapsedDeadline, setElapsedDeadline] = useState<number | null>(null);

  useEffect(() => {
    if (deadline === null) return;
    const target = deadline;
    let timer: number;

    function checkDeadline() {
      const remaining = target - Date.now();
      if (remaining <= 0) {
        setElapsedDeadline(target);
      } else {
        timer = window.setTimeout(checkDeadline, Math.min(remaining, 2_147_483_647));
      }
    }

    timer = window.setTimeout(checkDeadline, Math.min(Math.max(0, target - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [deadline]);

  return deadline !== null && elapsedDeadline === deadline;
}

type Overview = {
  date: string;
  feed: SportScoreFeed;
  matches: { status: string }[];
};

export function useSportScoreOverview<T extends Overview>(
  sport: "football" | "cricket",
  initialData: T,
  date: string,
  competition: string | null,
  onOverview?: (data: T) => void,
) {
  const attemptedAnotherQuery = useRef(false);
  const deadline = useRef(initialData.feed.retryAt ?? null);
  const [snapshot, setSnapshot] = useState({ data: initialData, competition: null as string | null });
  const [failure, setFailure] = useState(initialData.feed.state === "unavailable");
  const [retryAt, setRetryAt] = useState(initialData.feed.retryAt ?? null);
  const cooldownElapsed = useDeadlineElapsed(retryAt);
  const coolingDown = retryAt !== null && !cooldownElapsed;
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const matchingSnapshot = snapshot.data.date === date && snapshot.competition === competition;
  const { fetchedAt, stale: serverStale } = snapshot.data.feed;
  const freshnessElapsed = useDeadlineElapsed(
    matchingSnapshot && fetchedAt !== null && !serverStale && !failure ? fetchedAt + freshnessWindowMs : null,
  );
  const stale = matchingSnapshot && fetchedAt !== null && (failure || serverStale === true || freshnessElapsed);
  const matches = matchingSnapshot && (!failure || stale) ? snapshot.data.matches : [];
  const overview = { ...snapshot.data, matches };

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    function schedulePoll(data: T) {
      if (sport === "cricket" && (data.feed.retryAt ?? 0) <= Date.now() && data.feed.state === "available" && data.matches.some((match) => match.status === "live")) {
        timer = window.setTimeout(() => void load(false), 60_000);
      }
    }

    async function load(interactive: boolean) {
      if (interactive) setLoading(true);
      try {
        const params = new URLSearchParams({ date });
        if (competition) params.set("competition", competition);
        const response = await fetch("/api/" + sport + "/overview?" + params, { signal: controller.signal });
        if (!response.ok) {
          const header = response.headers.get("Retry-After");
          const serverDeadline = header ? Date.parse(header) : NaN;
          if (Number.isFinite(serverDeadline) && serverDeadline > Date.now() && !controller.signal.aborted) {
            deadline.current = serverDeadline;
            setRetryAt(serverDeadline);
          }
          throw new Error("Feed unavailable");
        }
        const data = (await response.json()) as T;
        if (controller.signal.aborted) return;
        setSnapshot({ data, competition });
        setFailure(false);
        const nextDeadline = data.feed.retryAt ?? 0;
        deadline.current = nextDeadline > Date.now() ? nextDeadline : null;
        setRetryAt(deadline.current);
        onOverview?.(data);
        schedulePoll(data);
      } catch {
        if (!controller.signal.aborted) setFailure(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    // The server snapshot already covers the initial date and all competitions.
    if (!attemptedAnotherQuery.current && revision === 0 && date === initialData.date && competition === null) {
      schedulePoll(initialData);
    } else {
      attemptedAnotherQuery.current = true;
      if ((deadline.current ?? 0) <= Date.now()) {
        void load(true);
      } else {
        timer = window.setTimeout(() => {
          setFailure(true);
          setLoading(false);
        }, 0);
      }
    }

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [sport, initialData, date, competition, revision, onOverview]);

  return {
    overview,
    loading,
    unavailable: failure,
    partial: matchingSnapshot && !failure && overview.feed.state === "partial",
    stale,
    coolingDown,
    retryAt,
    retry: () => setRevision((value) => value + 1),
  };
}
