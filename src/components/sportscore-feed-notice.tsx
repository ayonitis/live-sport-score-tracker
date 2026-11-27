import { RefreshCw } from "lucide-react";

export function SportScoreFeedNotice({
  unavailable,
  partial,
  stale,
  fetchedAt,
  coolingDown,
  retryAt = null,
  loading,
  retry,
}: {
  unavailable: boolean;
  partial: boolean;
  stale: boolean;
  fetchedAt: number | null;
  coolingDown: boolean;
  retryAt: number | null;
  loading: boolean;
  retry: () => void;
}) {
  if (!unavailable && !partial && !stale && retryAt === null) return null;

  const coverageLimited = partial && fetchedAt === null;
  const heading = unavailable ? "Scores temporarily unavailable"
    : coverageLimited ? "Competition coverage unavailable"
    : partial ? "Some fixtures are unavailable"
    : stale ? "Scores may be out of date"
    : "SportScore refresh paused";
  const formatDhakaTime = (timestamp: number) => new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "Asia/Dhaka",
  }).format(timestamp);

  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-stone-800">
      <div role="status">
        <p className="font-semibold">{heading}</p>
        {stale && fetchedAt !== null ? (
          <p className="mt-1">Showing stale SportScore data for this selection. Oldest fixture data fetched at {formatDhakaTime(fetchedAt)} (Dhaka).</p>
        ) : null}
        {unavailable && !stale ? <p className="mt-1">SportScore could not update this selection. Try again later.</p> : null}
        {partial ? (
          <p className="mt-1">
            {coverageLimited
              ? "SportScore returned no supported competitions. Fixtures could not be checked."
              : "SportScore returned only part of this selection. The fixtures shown may be incomplete."}
          </p>
        ) : null}
        {retryAt !== null ? (
          <p className="mt-1">
            {coolingDown ? "Retry available at " + formatDhakaTime(retryAt) + " (Dhaka)." : "You can retry now."}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={retry}
        disabled={coolingDown || loading}
        className="mt-3 inline-flex items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 py-2 font-medium disabled:opacity-50"
      >
        <RefreshCw className="h-4 w-4" aria-hidden="true" /> Retry
      </button>
    </div>
  );
}
