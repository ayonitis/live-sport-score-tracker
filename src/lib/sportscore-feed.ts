export type SportScoreFeed = {
  state: "available" | "partial" | "unavailable";
  stale?: boolean;
  fetchedAt: number | null;
  retryAt?: number | null;
};
