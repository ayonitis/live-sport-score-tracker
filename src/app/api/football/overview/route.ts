import { NextRequest, NextResponse } from "next/server";
import { sportScoreFailure } from "@/lib/sportscore-request";
import { getFootballOverview } from "@/lib/football/sportscore";

function normalizeDateParam(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }

  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function normalizeCompetitionParam(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
}

export async function GET(request: NextRequest) {
  try {
    const date = normalizeDateParam(request.nextUrl.searchParams.get("date"));
    const competition = normalizeCompetitionParam(request.nextUrl.searchParams.get("competition"));
    const overview = await getFootballOverview(date, competition);

    return NextResponse.json(overview, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const { message, retryAt } = sportScoreFailure(error);
    const headers = new Headers({ "Cache-Control": "no-store" });
    if (retryAt !== null) headers.set("Retry-After", new Date(Math.ceil(retryAt / 1000) * 1000).toUTCString());
    return NextResponse.json({ error: message, retryAt }, { status: retryAt === null ? 502 : 503, headers });
  }
}
