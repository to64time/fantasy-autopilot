import { ActivityTable } from "@/components/ActivityTable";
import { leagueOr404 } from "@/lib/data";
import { parseBefore } from "@/lib/paging";

export const dynamic = "force-dynamic";

export default async function LeagueActivity({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<{ before?: string | string[] }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  return <ActivityTable leagueId={l.id} before={parseBefore((await searchParams).before)} />;
}
