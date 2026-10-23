import { ActivityTable } from "@/components/ActivityTable";
import { leagueOr404 } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function LeagueActivity({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  return <ActivityTable leagueId={l.id} />;
}
