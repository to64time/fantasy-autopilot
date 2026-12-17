import { Inbox } from "@/components/Inbox";
import { leagueOr404 } from "@/lib/data";

export const dynamic = "force-dynamic";

/** One league's inbox tab. */
export default async function InboxLeague({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<{ flash?: string; tone?: string; before?: string | string[] }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  return <Inbox leagueId={l.id} sp={await searchParams} />;
}
