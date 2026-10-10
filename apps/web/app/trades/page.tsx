import { desc, eq } from "drizzle-orm";
import { gradeTrade, type TradeGrade, type TradeIdea, type TradePlayer } from "@fa/decisions";
import { leagues, snapshots } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Snapshot = { leagueId: string; periodKey: string; generatedAt: string; myTeam: number; weeks: number[]; ideas: TradeIdea[]; teams: Record<string, TradePlayer[]>; protectedPlayerIds: string[]; ruleset: unknown; notes: string[] };
const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);

export default async function Trades({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "trade-ideas")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const snap = rows[0]?.payload as Snapshot | undefined;
  if (!snap) return <p>No trade ideas yet: the Tuesday job stores them once the worker runs.</p>;
  const [league] = await db().select().from(leagues).where(eq(leagues.id, snap.leagueId));
  const protectedIds = league?.settings.protectedPlayerIds ?? snap.protectedPlayerIds;
  const mine = snap.teams[String(snap.myTeam)] ?? [];
  const otherTeams = Object.keys(snap.teams).map(Number).filter((t) => t !== snap.myTeam).sort((a, b) => a - b);
  const team = Number(q.team) || otherTeams[0]!;
  const theirs = snap.teams[String(team)] ?? [];
  const give = list(q.give), get = list(q.get);
  let graded: TradeGrade | undefined;
  let gradeError: string | undefined;
  if (give.length || get.length) {
    try {
      graded = gradeTrade(requireRuleset(snap.ruleset), mine, theirs, { give, get }, { protectedIds });
    } catch (e) {
      gradeError = (e as Error).message;
    }
  }
  const weeksLabel = `${snap.weeks[0]}–${snap.weeks[snap.weeks.length - 1]}`;
  return (
    <div>
      <h1>Trades · {snap.periodKey}</h1>
      <p style={{ color: "#999" }}>Rest-of-season values for weeks {weeksLabel}, computed {snap.generatedAt.slice(0, 16).replace("T", " ")} UTC. Nothing here sends anything: every trade is proposed and accepted by you on Yahoo.</p>
      <h2>Grade an offer</h2>
      <form method="get" style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
        <label>Other team <select name="team" defaultValue={team}>{otherTeams.map((t) => <option key={t} value={t}>Team {t}</option>)}</select> <button type="submit" name="pick" value="1">switch</button></label>
        <span />
        <label>I give<br /><select name="give" multiple size={10} defaultValue={give} style={{ width: "100%" }}>{[...mine].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id} disabled={protectedIds.includes(p.id)}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{protectedIds.includes(p.id) ? " · protected" : ""}</option>)}</select></label>
        <label>I get<br /><select name="get" multiple size={10} defaultValue={get} style={{ width: "100%" }}>{[...theirs].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}</option>)}</select></label>
        <button type="submit">Grade</button>
      </form>
      {gradeError ? <p style={{ color: "#f66" }}>{gradeError}</p> : null}
      {graded ? (
        <div style={{ border: "1px solid #2a2d35", padding: 12, marginTop: 12 }}>
          <div style={{ fontSize: 18 }}><b>{graded.verdict.toUpperCase()}</b> — {graded.reason}</div>
          <div>Me: {f(graded.mine.delta)} over {graded.weeks} weeks ({f(graded.mine.perWeek)}/week), roster {graded.mine.rosterAfter}</div>
          <div>Team {team}: {f(graded.theirs.delta)} ({f(graded.theirs.perWeek)}/week), roster {graded.theirs.rosterAfter}</div>
          {graded.issues.map((i, k) => <div key={k} style={{ color: "#fc6" }}>{i}</div>)}
        </div>
      ) : null}
      <h2>Ideas</h2>
      {snap.ideas.length === 0 ? <p>None clear the bar (helps me by 1.5+ points a week without hurting the other side).</p> : (
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr><th align="left">Team</th><th align="left">Give</th><th align="left">Get</th><th align="right">Me /wk</th><th align="right">Them /wk</th></tr></thead>
          <tbody>{snap.ideas.map((i, k) => (
            <tr key={k} style={{ borderTop: "1px solid #2a2d35" }}>
              <td><a href={`/trades?team=${i.team}&give=${i.offer.give.join(",")}&get=${i.offer.get.join(",")}`} style={{ color: "#9cf" }}>Team {i.team}</a></td>
              <td>{i.giveNames.join(", ")}</td><td>{i.getNames.join(", ")}</td>
              <td align="right">{f(i.grade.mine.perWeek)}</td><td align="right">{f(i.grade.theirs.perWeek)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <ul style={{ color: "#999", fontSize: 13 }}>{snap.notes.map((n, k) => <li key={k}>{n}</li>)}</ul>
    </div>
  );
}

function sum(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}
