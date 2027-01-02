import type { Scouting } from "@fa/planner/nba-scouting";
import { SCOUTING_KIND } from "@fa/planner/nba-scouting";
import { ScoutingIndex } from "@/components/Scouting";
import { latestSnapshot, leagueOr404 } from "@/lib/data";

export const dynamic = "force-dynamic";

/**
 * The scouting reports on the other 29 GMs (Kyle, Dec 27 2026; docs/GM-SCOUTING.md): every team, best aim first, each
 * linking its own page. Under the League tab. Behind the site's sign-in like every page (proxy.ts): the reports hold
 * owners' words from Slack, so they live only in the database.
 */
export default async function Gms({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">The scouting reports are built for the Hawks.</p>;
  const snap = await latestSnapshot<Scouting>(l.id, SCOUTING_KIND);
  if (!snap) return <p className="empty">No scouting reports yet. They are built each night with the league sweep (about 10:40 PM PT).</p>;
  return <ScoutingIndex s={snap.payload} at={snap.fetchedAt} league={l.id} />;
}
