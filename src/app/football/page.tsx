import { FootballDashboard } from "@/components/football/football-dashboard";
import { getFootballOverview, getFallbackFootballOverview } from "@/lib/football/sportscore";

export const dynamic = "force-dynamic";

export default async function FootballPage() {
  const overview = await getFootballOverview().catch(getFallbackFootballOverview);
  return <FootballDashboard initialData={overview} />;
}
