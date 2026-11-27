import { CricketDashboard } from "@/components/cricket/cricket-dashboard";
import { getCricketOverview, getFallbackCricketOverview } from "@/lib/cricket/sportscore";

export const dynamic = "force-dynamic";

export default async function CricketPage() {
  let overview;

  try {
    overview = await getCricketOverview();
  } catch (error) {
    overview = getFallbackCricketOverview(error);
  }

  return <CricketDashboard initialData={overview} />;
}
