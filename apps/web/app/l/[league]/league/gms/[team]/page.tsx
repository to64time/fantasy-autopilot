import { notFound } from "next/navigation";
import type { Scouting } from "@fa/planner/nba-scouting";
import { SCOUTING_KIND } from "@fa/planner/nba-scouting";
import { ScoutingReportView, reportFor } from "@/components/Scouting";
import { latestSnapshot, leagueOr404 } from "@/lib/data";

export const dynamic = "force-dynamic";

/**
 * One GM's scouting report (Kyle, Dec 27 2026: "One page per owner: what they buy, what they turn down and what they
 * need, used to aim your trade pitches"; docs/GM-SCOUTING.md), by the team's Fantrax id. Behind the site's sign-in.
 */
export default async function Gm({ params }: { params: Promise<{ league: string; team: string }> }) {
  const { league, team } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") notFound();
  const snap = await latestSnapshot<Scouting>(l.id, SCOUTING_KIND);
  if (!snap) return <p className="empty">No scouting reports yet. They are built each night with the league sweep (about 10:40 PM PT).</p>;
  const r = reportFor(snap.payload, decodeURIComponent(team));
  if (!r) notFound();
  return <ScoutingReportView s={snap.payload} r={r} at={snap.fetchedAt} league={l.id} />;
}
