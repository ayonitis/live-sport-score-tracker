import "server-only";

import { unstable_cache } from "next/cache";
import { fetchSportScoreJson, sportScoreFailure, sportScoreRetryAt } from "@/lib/sportscore-request";
import { preferredTopCompetitions, preferredTopLeagues } from "@/lib/football/preferred-competitions";
import type {
  CompetitionCatalog,
  CompetitionFilterItem,
  DataDiagnostics,
  FootballMatch,
  FootballOverviewData,
  FootballProviderMatch,
  MatchStatus,
  PreferredCompetitionTarget,
} from "@/lib/football/types";

const SPORTSCORE_BASE_URL = "https://sportscore.com";
const FOOTBALL_SPORT = "football";
const DHAKA_TIMEZONE = "Asia/Dhaka";
const SPORTSC0RE_MAX_DAY_LIMIT = 200;

type SportScoreSearchCompetition = {
  name?: string;
  slug?: string;
  logo?: string;
};

type SportScoreSearchResponse = {
  competitions?: SportScoreSearchCompetition[];
};

type SportScoreFixturesResponse = {
  date?: string;
  count?: number;
  matches?: FootballProviderMatch[];
};

type FixturesFetchResult = {
  count: number;
  fetchedAt: number;
  matches: FootballProviderMatch[];
};

function normalizeKey(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function slugify(value: string): string {
  return normalizeKey(value).replace(/\s+/g, "-");
}

function parseMatchId(match: FootballProviderMatch): string {
  const url = match.url?.trim() ?? "";
  if (!url) {
    return `${slugify(match.home ?? "home")}-${slugify(match.away ?? "away")}-${match.time ?? "time"}`;
  }

  const segments = url.split("/").filter(Boolean);
  return segments.at(-1) ?? url;
}

function parseStatusFromText(text?: string): MatchStatus {
  const normalized = normalizeKey(text ?? "");

  if (!normalized) return "unknown";
  if (normalized.includes("postpon")) return "postponed";
  if (normalized.includes("cancel")) return "cancelled";
  if (normalized.includes("abandon")) return "abandoned";
  if (normalized.includes("suspend")) return "suspended";
  if (normalized.includes("live") || normalized.includes("in play")) return "live";
  if (normalized.includes("finish") || normalized.includes("ft")) return "finished";
  if (normalized.includes("upcoming") || normalized.includes("scheduled") || normalized.includes("not started")) {
    return "upcoming";
  }

  return "unknown";
}

function toMatchStatus(rawStatus?: string, rawStatusText?: string): MatchStatus {
  if (rawStatus === "live" || rawStatus === "upcoming" || rawStatus === "finished") {
    return rawStatus;
  }

  return parseStatusFromText(rawStatusText);
}

function formatDhakaDate(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DHAKA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
}

function getTodayDhakaDate(): string {
  return formatDhakaDate(new Date());
}

function isValidDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function getUtcDatesForDhakaDate(dhakaDate: string): string[] {
  const start = new Date(`${dhakaDate}T00:00:00+06:00`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1);
  const dates = new Set<string>([start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)]);
  return Array.from(dates);
}

function isMatchOnDhakaDate(utcKickoff: string, dhakaDate: string): boolean {
  if (!utcKickoff) return false;
  const date = new Date(utcKickoff);
  if (Number.isNaN(date.getTime())) return false;
  return formatDhakaDate(date) === dhakaDate;
}

function normalizeMatch(raw: FootballProviderMatch, competition: CompetitionFilterItem): FootballMatch {
  const rawUrl = raw.url?.trim() || "";
  const resolvedUrl = rawUrl.startsWith("http") ? rawUrl : rawUrl ? `${SPORTSCORE_BASE_URL}${rawUrl}` : "";
  const resolvedCompetitionName = raw.competition?.trim() || competition.name;
  const resolvedCompetitionLogo = raw.competition_logo?.trim() || competition.logoUrl;

  return {
    id: parseMatchId(raw),
    url: resolvedUrl,
    homeTeam: {
      name: raw.home?.trim() || "Home team",
      logoUrl: raw.home_logo?.trim() || "",
    },
    awayTeam: {
      name: raw.away?.trim() || "Away team",
      logoUrl: raw.away_logo?.trim() || "",
    },
    homeScore: String(raw.home_score ?? "-"),
    awayScore: String(raw.away_score ?? "-"),
    status: toMatchStatus(raw.status, raw.status_text),
    statusText: raw.status_text?.trim() || "Scheduled",
    kickoffUtc: raw.time?.trim() || "",
    competition: {
      id: competition.id,
      name: resolvedCompetitionName,
      logoUrl: resolvedCompetitionLogo,
      key: normalizeKey(resolvedCompetitionName),
    },
  };
}

function scoreCompetitionMatch(candidateName: string, preferredLabel: string, aliases: string[]): number {
  const normalizedCandidate = normalizeKey(candidateName);
  const preferredNames = [preferredLabel, ...aliases].map(normalizeKey);

  if (preferredNames.includes(normalizedCandidate)) return 100;
  if (preferredNames.some((name) => normalizedCandidate.startsWith(name))) return 80;
  if (preferredNames.some((name) => normalizedCandidate.includes(name))) return 60;

  return 0;
}

function resolvePreferredCompetition(
  target: PreferredCompetitionTarget,
  candidates: SportScoreSearchCompetition[],
): CompetitionFilterItem {
  let best: SportScoreSearchCompetition | null = null;
  let bestScore = -1;

  for (const candidate of candidates) {
    const name = candidate.name?.trim();
    if (!name) continue;

    const score = scoreCompetitionMatch(name, target.label, target.aliases);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }

  if (!best || bestScore < 80) {
    return {
      key: target.key,
      id: target.key,
      name: target.label,
      logoUrl: "",
      slug: "",
      matchKeys: [target.label, ...target.aliases].map(normalizeKey),
      supported: false,
      supportNote: "Not found in current SportScore competition metadata.",
    };
  }

  const resolvedName = best.name?.trim() || target.label;
  const slug = best.slug?.trim() || slugify(resolvedName);

  return {
    key: target.key,
    id: target.key,
    name: resolvedName,
    logoUrl: best.logo?.trim() || "",
    slug,
    matchKeys: Array.from(new Set([resolvedName, target.label, ...target.aliases].map(normalizeKey))),
    supported: true,
  };
}

async function fetchPreferredCompetitionTargets(targets: PreferredCompetitionTarget[]): Promise<CompetitionFilterItem[]> {
  return mapWithConcurrency(
    targets, 2, async (target) => {
      const params = new URLSearchParams({ sport: FOOTBALL_SPORT, q: target.searchQuery, limit: "12" });
      const response = await fetchSportScoreJson<SportScoreSearchResponse>(
        `${SPORTSCORE_BASE_URL}/api/v1/search/?${params.toString()}`,
        "competitions",
      );

      return resolvePreferredCompetition(target, response.competitions ?? []);
    },
  );
}

const getCachedCompetitionCatalog = unstable_cache(
  async (): Promise<CompetitionCatalog> => {
    const items = await fetchPreferredCompetitionTargets([...preferredTopCompetitions, ...preferredTopLeagues]);
    const topCompetitions = items.slice(0, preferredTopCompetitions.length);
    const topLeagues = items.slice(preferredTopCompetitions.length);

    return {
      topCompetitions,
      topLeagues,
      limitationNote:
        "Curated competitions use stable provider slugs from SportScore search metadata. Selecting a competition triggers competition-specific fixture requests.",
    };
  },
  ["football-curated-competition-catalog-v3"],
  { revalidate: 60 * 60 * 6 },
);

async function fetchCompetitionFixturesByUtcDate(competitionSlug: string, utcDate: string): Promise<FixturesFetchResult> {
  const cacheKey = `sportscore-competition-v2-${competitionSlug}-${utcDate}`;

  const cachedFetcher = unstable_cache(
    async () => {
      const params = new URLSearchParams({
        sport: FOOTBALL_SPORT,
        competition: competitionSlug,
        date: utcDate,
        limit: String(SPORTSC0RE_MAX_DAY_LIMIT),
      });

      const response = await fetchSportScoreJson<SportScoreFixturesResponse>(
        `${SPORTSCORE_BASE_URL}/api/v1/fixtures/?${params.toString()}`,
        "matches",
      );

      return {
        count: response.count ?? 0,
        fetchedAt: Date.now(),
        matches: response.matches ?? [],
      };
    },
    [cacheKey],
    { revalidate: 60 * 2 },
  );

  return cachedFetcher();
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let index = 0;

  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await task(items[current]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

type CompetitionFetchOutcome = {
  item: CompetitionFilterItem;
  matches: FootballMatch[];
  failed: boolean;
  fetchedAt?: number;
  error?: unknown;
};

async function fetchCompetitionMatchesForDhakaDate(
  item: CompetitionFilterItem,
  dhakaDate: string,
  utcDates: string[],
): Promise<CompetitionFetchOutcome> {
  if (!item.supported || !item.slug) {
    return { item, matches: [], failed: false };
  }

  try {
    const responses = await Promise.all(utcDates.map((utcDate) => fetchCompetitionFixturesByUtcDate(item.slug, utcDate)));
    const rawMatches = responses.flatMap((response) => response.matches);
    const matchKeySet = new Set(item.matchKeys);

    const matches = normalizeFromProviderMatches(rawMatches, dhakaDate, (match) => {
      const competitionName = match.competition?.trim() || "";
      const key = normalizeKey(competitionName);
      return matchKeySet.has(key) ? item : null;
    });

    return { item, matches, failed: false, fetchedAt: Math.min(...responses.map((response) => response.fetchedAt)) };
  } catch (error) {
    return { item, matches: [], failed: true, error };
  }
}

function normalizeFromProviderMatches(
  matches: FootballProviderMatch[],
  dhakaDate: string,
  resolveCompetition: (match: FootballProviderMatch) => CompetitionFilterItem | null,
): FootballMatch[] {
  const normalized = matches
    .filter((match) => isMatchOnDhakaDate(match.time?.trim() || "", dhakaDate))
    .map((match) => {
      const competition = resolveCompetition(match);
      if (!competition) return null;
      return normalizeMatch(match, competition);
    })
    .filter((match): match is FootballMatch => match !== null);

  return Array.from(new Map(normalized.map((match) => [match.id, match])).values()).sort(
    (a, b) => new Date(a.kickoffUtc).getTime() - new Date(b.kickoffUtc).getTime(),
  );
}

export async function getFootballOverview(date?: string, competitionId?: string): Promise<FootballOverviewData> {
  const safeDhakaDate = date && isValidDateString(date) ? date : getTodayDhakaDate();
  const catalog = await getCachedCompetitionCatalog();
  const allItems = [...catalog.topCompetitions, ...catalog.topLeagues];
  const utcDates = getUtcDatesForDhakaDate(safeDhakaDate);
  const supportedItems = allItems.filter((item) => item.supported);
  const coverageLimited = supportedItems.length === 0;

  const selectedCompetition =
    competitionId && competitionId !== "all"
      ? allItems.find((item) => item.id === competitionId && item.supported) ?? null
      : null;

  let matches: FootballMatch[] = [];
  let failedCompetitionRequests = 0;
  let fetchedAt: number | null = null;
  const technicalNotes: string[] = [];

  if (selectedCompetition) {
    const responses = await Promise.all(
      utcDates.map((utcDate) => fetchCompetitionFixturesByUtcDate(selectedCompetition.slug, utcDate)),
    );
    fetchedAt = Math.min(...responses.map((response) => response.fetchedAt));
    const rawMatches = responses.flatMap((response) => response.matches);

    matches = normalizeFromProviderMatches(rawMatches, safeDhakaDate, () => selectedCompetition);
    technicalNotes.push(`Competition-specific mode for ${selectedCompetition.name} using slug ${selectedCompetition.slug}.`);
  } else {

    const outcomes = await mapWithConcurrency(supportedItems, 2, async (item) =>
      fetchCompetitionMatchesForDhakaDate(item, safeDhakaDate, utcDates),
    );

    failedCompetitionRequests = outcomes.filter((outcome) => outcome.failed).length;
    if (outcomes.length > 0 && failedCompetitionRequests === outcomes.length) {
      throw outcomes[0].error;
    }
    const timestamps = outcomes.flatMap((outcome) => outcome.fetchedAt === undefined ? [] : [outcome.fetchedAt]);
    fetchedAt = timestamps.length > 0 ? Math.min(...timestamps) : null;
    matches = outcomes
      .flatMap((outcome) => outcome.matches)
      .sort((a, b) => new Date(a.kickoffUtc).getTime() - new Date(b.kickoffUtc).getTime());

    technicalNotes.push("All-competitions mode uses curated competition-specific requests with low concurrency.");
  }

  const diagnostics: DataDiagnostics = {
    provider: "sportscore",
    timezone: "Asia/Dhaka",
    requestedDhakaDate: safeDhakaDate,
    queriedUtcDates: utcDates,
    supportedCompetitionCount: supportedItems.length,
    unsupportedCompetitionCount: allItems.filter((item) => !item.supported).length,
    failedCompetitionRequests,
    completeness: coverageLimited || failedCompetitionRequests > 0 ? "partial" : "complete",
    technicalNotes,
  };

  return {
    date: safeDhakaDate,
    matches,
    feed: {
      state: diagnostics.completeness === "partial" ? "partial" : "available",
      fetchedAt,
      stale: fetchedAt !== null && Date.now() - fetchedAt > 120_000,
      retryAt: sportScoreRetryAt(),
    },
    competitionCatalog: coverageLimited
      ? { ...catalog, limitationNote: "SportScore returned no supported competitions." }
      : catalog,
    diagnostics,
  };
}

export function getFallbackFootballOverview(error: unknown): FootballOverviewData {
  const date = getTodayDhakaDate();
  return {
    date,
    matches: [],
    feed: { state: "unavailable", fetchedAt: null, retryAt: sportScoreFailure(error).retryAt },
    competitionCatalog: {
      topCompetitions: preferredTopCompetitions.map((target) => resolvePreferredCompetition(target, [])),
      topLeagues: preferredTopLeagues.map((target) => resolvePreferredCompetition(target, [])),
      limitationNote: "Competition filters are temporarily unavailable.",
    },
    diagnostics: {
      provider: "sportscore",
      timezone: "Asia/Dhaka",
      requestedDhakaDate: date,
      queriedUtcDates: getUtcDatesForDhakaDate(date),
      supportedCompetitionCount: 0,
      unsupportedCompetitionCount: preferredTopCompetitions.length + preferredTopLeagues.length,
      failedCompetitionRequests: 1,
      completeness: "partial",
      technicalNotes: [],
    },
  };
}
