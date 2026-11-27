import "server-only";

const unavailableMessage = "SportScore is temporarily unavailable. Please try again later.";
const defaultCooldownMs = 60_000;
let retryAt = 0;

class SportScoreError extends Error {
  constructor(readonly retryAfter?: number) {
    super(unavailableMessage);
  }
}

function rejectRequest(sport: string, operation: string, reason: string, status?: number): never {
  console.warn("[SportScore]", { sport, operation, reason, status });
  throw new SportScoreError();
}

function getRetryAt(value: string | null, now: number): number {
  if (!value) return now + defaultCooldownMs;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? now + Math.max(0, delay) : now + defaultCooldownMs;
}

export async function fetchSportScoreJson<T>(url: string, collection: "competitions" | "matches"): Promise<T> {
  const endpoint = new URL(url);
  const sport = endpoint.searchParams.get("sport") ?? "unknown";
  const operation = collection === "competitions" ? "discovery" : "fixtures";
  if (retryAt > Date.now()) throw new SportScoreError(retryAt);

  const signal = AbortSignal.timeout(8_000);
  let response: Response;
  try {
    response = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" }, signal });
  } catch {
    return rejectRequest(sport, operation, signal.aborted ? "timeout" : "network error");
  }

  if (response.status === 429) {
    retryAt = Math.max(retryAt, getRetryAt(response.headers.get("Retry-After"), Date.now()));
    console.warn("[SportScore]", { sport, operation, status: 429, retryAt });
    throw new SportScoreError(retryAt);
  }
  if (!response.ok) return rejectRequest(sport, operation, "HTTP error", response.status);
  if (!response.headers.get("content-type")?.includes("application/json")) {
    return rejectRequest(sport, operation, "non-JSON response", response.status);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return rejectRequest(sport, operation, signal.aborted ? "timeout" : "invalid or empty JSON");
  }
  if (!data || typeof data !== "object" || !Array.isArray((data as Record<string, unknown>)[collection])) {
    return rejectRequest(sport, operation, "missing response collection");
  }

  return data as T;
}

export function sportScoreRetryAt(): number | null {
  return retryAt > Date.now() ? retryAt : null;
}

export function sportScoreFailure(error: unknown) {
  if (!(error instanceof SportScoreError)) {
    console.error("[SportScore] Unexpected overview failure", { type: error instanceof TypeError ? "TypeError" : "unexpected" });
  }
  const deadline = Math.max(retryAt, error instanceof SportScoreError ? error.retryAfter ?? 0 : 0);
  return { message: unavailableMessage, retryAt: deadline > Date.now() ? deadline : null };
}
