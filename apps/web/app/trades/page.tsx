import { desc, eq } from "drizzle-orm";
import { gradeTrade, type TradeGrade, type TradeIdea, type TradePlayer } from "@fa/decisions";
import { leagues, snapshots } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type MarketPlayer = { market: number; ownValue: number; prePosRank?: number; curPosRank?: number };
type Valuation = { kind: "expected" | "simulated"; draws: number; seedKey: string; firstWeek: number };
type Snapshot = { leagueId: string; periodKey: string; generatedAt: string; myTeam: number; weeks: number[]; weights?: number[]; weeksEquivalent?: number; ideas: TradeIdea[]; teams: Record<string, TradePlayer[]>; protectedPlayerIds: string[]; ruleset: unknown; market?: { version: string; source: string; fetchedAt: string; week: number; players: Record<string, MarketPlayer> }; valuation?: Valuation; notes: string[] };
type Incoming = {
  offer: { id: string; otherTeam?: number; otherTeamName?: string; give: string[]; get: string[]; names?: Record<string, string> };
  graded?: { giveNames: string[]; getNames: string[]; grade: TradeGrade };
  decision?: "accept" | "reject";
  hold?: string;
  matched?: { kind: "declined" | "pending"; note: { date?: string; note?: string } };
};
type PlanSnap = { periodKey: string; generatedAt: string; tradeOffers?: Incoming[] };
const f = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);

export default async function Trades({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const rows = await db().select().from(snapshots).where(eq(snapshots.kind, "trade-ideas")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const snap = rows[0]?.payload as Snapshot | undefined;
  const planRows = await db().select().from(snapshots).where(eq(snapshots.kind, "plan")).orderBy(desc(snapshots.fetchedAt)).limit(1);
  const plan = planRows[0]?.payload as PlanSnap | undefined;
  const incoming = <IncomingOffers plan={plan} />;
  if (!snap) return <div>{incoming}<p>No trade ideas yet: the Tuesday job stores them once the worker runs.</p></div>;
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
      // The snapshot's valuation (v1.3/v1.4: the seeded availability simulation) so the page grades exactly as the worker did.
      const v = snap.valuation;
      graded = gradeTrade(requireRuleset(snap.ruleset), mine, theirs, { give, get }, { protectedIds, weeksEquivalent: snap.weeksEquivalent, ...(v ? { valuation: v.kind, draws: v.draws, seedKey: v.seedKey, firstWeek: v.firstWeek, weights: snap.weights } : {}) });
    } catch (e) {
      gradeError = (e as Error).message;
    }
  }
  const weeksLabel = `${snap.weeks[0]}–${snap.weeks[snap.weeks.length - 1]}`;
  const market = snap.market;
  const mv = (id: string) => market?.players[id];
  const mvLabel = (p: TradePlayer) => {
    const m = mv(p.id);
    return m ? ` · mkt ${m.market.toFixed(0)}${m.curPosRank !== undefined ? ` (${p.positions[0]}${m.curPosRank}, pre ${m.prePosRank})` : ""}` : "";
  };
  const marketOf = (ids: string[]) => ids.reduce((a, id) => a + (mv(id)?.market ?? 0), 0);
  const withMarket = snap.ideas.some((i) => i.acceptance);
  return (
    <div>
      <h1>Trades · {snap.periodKey}</h1>
      <p style={{ color: "#999" }}>Rest-of-season values for weeks {weeksLabel}{snap.weights?.some((w) => w !== 1) ? ` (playoff weeks weighted by the odds of playing them: ${snap.weeks.map((w, i) => (snap.weights![i] !== 1 ? `wk${w} ×${snap.weights![i]!.toFixed(2)}` : "")).filter(Boolean).join(", ")})` : ""}, computed {snap.generatedAt.slice(0, 16).replace("T", " ")} UTC{snap.valuation?.kind === "simulated" ? `; values are the best lineup over ${snap.valuation.draws} availability draws per week (seeded, so a grade here equals the worker's)` : ""}. Nothing here sends anything: a proposal or an accept only goes to Yahoo after your Approve on the alert.</p>
      {incoming}
      <h2>Grade an offer</h2>
      <form method="get" style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr", alignItems: "start" }}>
        <label>Other team <select name="team" defaultValue={team}>{otherTeams.map((t) => <option key={t} value={t}>Team {t}</option>)}</select> <button type="submit" name="pick" value="1">switch</button></label>
        <span />
        <label>I give<br /><select name="give" multiple size={10} defaultValue={give} style={{ width: "100%" }}>{[...mine].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id} disabled={protectedIds.includes(p.id)}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{mvLabel(p)}{protectedIds.includes(p.id) ? " · protected" : ""}</option>)}</select></label>
        <label>I get<br /><select name="get" multiple size={10} defaultValue={get} style={{ width: "100%" }}>{[...theirs].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{mvLabel(p)}</option>)}</select></label>
        <button type="submit">Grade</button>
      </form>
      {gradeError ? <p style={{ color: "#f66" }}>{gradeError}</p> : null}
      {graded ? (
        <div style={{ border: "1px solid #2a2d35", padding: 12, marginTop: 12 }}>
          <div style={{ fontSize: 18 }}><b>{graded.verdict.toUpperCase()}</b> — {graded.reason}</div>
          <div>Me: {f(graded.mine.delta)} over {graded.weeks} weeks ({f(graded.mine.perWeek)}/week), roster {graded.mine.rosterAfter}</div>
          <div>Team {team}: {f(graded.theirs.delta)} ({f(graded.theirs.perWeek)}/week), roster {graded.theirs.rosterAfter}</div>
          {market ? <div style={{ color: "#999" }}>Market: I give {marketOf(give).toFixed(1)}, get {marketOf(get).toFixed(1)} (Yahoo&apos;s ranks on the rest-of-season curve, {market.version}, read {market.fetchedAt.slice(0, 10)})</div> : null}
          {graded.issues.map((i, k) => <div key={k} style={{ color: "#fc6" }}>{i}</div>)}
        </div>
      ) : null}
      <h2>Ideas</h2>
      {snap.ideas.length === 0 ? <p>None clear the bar (helps me by 1.5+ points a week without hurting the other side; one-for-one and two-for-one).</p> : (
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr><th align="left">Team</th><th align="left">Shape</th><th align="left">Give</th><th align="left">Get</th><th align="right">Me /wk</th><th align="right">Them /wk</th>{withMarket ? <><th align="right">Mkt give</th><th align="right">Mkt get</th><th align="right">P(accept)</th><th align="right">EV</th><th align="left">Tags</th></> : null}</tr></thead>
          <tbody>{snap.ideas.map((i, k) => (
            <tr key={k} style={{ borderTop: "1px solid #2a2d35" }}>
              <td><a href={`/trades?team=${i.team}&give=${i.offer.give.join(",")}&get=${i.offer.get.join(",")}`} style={{ color: "#9cf" }}>Team {i.team}</a></td>
              <td>{i.shape ?? "1-for-1"}</td>
              <td>{i.giveNames.join(" + ")}</td><td>{i.getNames.join(" + ")}</td>
              <td align="right">{f(i.grade.mine.perWeek)}</td><td align="right">{f(i.grade.theirs.perWeek)}</td>
              {withMarket ? <><td align="right">{i.acceptance ? i.acceptance.marketGive.toFixed(0) : "–"}</td><td align="right">{i.acceptance ? i.acceptance.marketGet.toFixed(0) : "–"}</td><td align="right">{i.acceptance ? `${Math.round(100 * i.acceptance.pAccept)}%` : "–"}</td><td align="right">{i.acceptance ? i.acceptance.ev.toFixed(2) : "–"}</td><td>{i.tags?.join(", ") ?? ""}</td></> : null}
            </tr>
          ))}</tbody>
        </table>
      )}
      <p style={{ color: "#999", fontSize: 13 }}>One-for-one and two-for-one ideas (two of my depth players for one of theirs) are ranked in one list. A two-for-one leaves the other side one over the roster limit: they drop someone before it can go through.</p>
      {withMarket ? <p style={{ color: "#999", fontSize: 13 }}>Ideas are ordered by my gain × P(accept). P(accept) is the pre-registered prior (docs/MODEL.md item B): it orders ideas and removes none until it is refit from logged outcomes. Ideas where the other side would lose over 35% of market value are not listed (league-vote risk); 15-35% is tagged parity-band.</p> : null}
      <ul style={{ color: "#999", fontSize: 13 }}>{snap.notes.map((n, k) => <li key={k}>{n}</li>)}</ul>
    </div>
  );
}

function sum(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

/** The offers pending on Yahoo at the latest import, as the latest plan graded them. */
function IncomingOffers({ plan }: { plan: PlanSnap | undefined }) {
  const offers = plan?.tradeOffers ?? [];
  if (!plan) return null;
  const color = (d: Incoming["decision"]) => (d === "accept" ? "#6c6" : d === "reject" ? "#f66" : "#fc6");
  return (
    <div>
      <h2>Offers pending on Yahoo · {plan.periodKey}</h2>
      {offers.length === 0 ? <p style={{ color: "#999" }}>None at the latest import ({plan.generatedAt.slice(0, 16).replace("T", " ")} UTC).</p> : (
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead><tr><th align="left">From</th><th align="left">I give</th><th align="left">I get</th><th align="left">Verdict</th><th align="right">Me /wk</th><th align="right">Them /wk</th></tr></thead>
          <tbody>{offers.map((o, k) => {
            const name = (id: string) => o.offer.names?.[id] ?? id;
            const give = o.graded?.giveNames ?? o.offer.give.map(name);
            const get = o.graded?.getNames ?? o.offer.get.map(name);
            const verdict = o.decision ? o.decision.toUpperCase() : o.graded ? "YOUR CALL" : "HOLD";
            return (
              <tr key={k} style={{ borderTop: "1px solid #2a2d35", verticalAlign: "top" }}>
                <td>Team {o.offer.otherTeam ?? "?"}{o.offer.otherTeamName ? ` · ${o.offer.otherTeamName}` : ""}</td>
                <td>{give.join(", ") || "nobody"}</td><td>{get.join(", ") || "nobody"}</td>
                <td style={{ color: color(o.decision) }}><b>{verdict}</b>{o.matched ? ` · ${o.matched.kind} before${o.matched.note.date ? ` (${o.matched.note.date})` : ""}` : ""}<div style={{ color: "#999", fontSize: 13 }}>{o.graded?.grade.reason ?? o.hold}</div>{o.graded?.grade.issues.map((i, j) => <div key={j} style={{ color: "#fc6", fontSize: 13 }}>{i}</div>)}</td>
                <td align="right">{o.graded ? f(o.graded.grade.mine.perWeek) : "–"}</td><td align="right">{o.graded ? f(o.graded.grade.theirs.perWeek) : "–"}</td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
      <p style={{ color: "#999", fontSize: 13 }}>REJECT and ACCEPT are what the plan recorded as a trade_respond intent (in recommend mode you get the alert; an accept is sent only after your Approve). YOUR CALL is inside the ±2 / +1.5 band. HOLD could not be graded.</p>
    </div>
  );
}
