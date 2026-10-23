import { eq } from "drizzle-orm";
import { gradeTrade, type TradeGrade, type TradeIdea, type TradePlayer } from "@fa/decisions";
import { type RegisteredLeague, leagues } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { latestSnapshot, leagueOr404, teamName } from "@/lib/data";
import { db } from "@/lib/db";
import { signed, when } from "@/lib/format";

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
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

export default async function Trades({ params, searchParams }: { params: Promise<{ league: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport === "nba") {
    return (
      <section className="card stack-sm">
        <h2 className="eyebrow">Trades</h2>
        <p className="ink2">Hawks trades come with build items 5 and 6: the cap sheet with the CBA&apos;s salary matching, then a trade grader for any of the 30 teams. Until then <code>pnpm hawks:trade</code> grades one from a saved roster.</p>
      </section>
    );
  }
  const q = await searchParams;
  const snap = (await latestSnapshot<Snapshot>(l.id, "trade-ideas"))?.payload;
  const plan = (await latestSnapshot<PlanSnap>(l.id, "plan"))?.payload;
  const incoming = <IncomingOffers plan={plan} l={l} />;
  if (!snap) return <>{incoming}<p className="empty">No trade ideas yet: the Tuesday job stores them once the worker runs.</p></>;
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
  const protectedIds = row?.settings.protectedPlayerIds ?? snap.protectedPlayerIds;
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
  const base = `/l/${l.id}/trades`;
  return (
    <>
      <p className="notes">
        Rest-of-season values for weeks {weeksLabel}{snap.weights?.some((w) => w !== 1) ? ` (playoff weeks weighted by the odds of playing them: ${snap.weeks.map((w, i) => (snap.weights![i] !== 1 ? `wk${w} ×${snap.weights![i]!.toFixed(2)}` : "")).filter(Boolean).join(", ")})` : ""}, computed {when(snap.generatedAt)}{snap.valuation?.kind === "simulated" ? `; values are the best lineup over ${snap.valuation.draws} availability draws per week (seeded, so a grade here equals the worker's)` : ""}. Nothing here sends anything: a proposal or an accept only goes to Yahoo after your Approve on the alert.
      </p>
      {incoming}
      <section className="card stack-sm" aria-labelledby="grade">
        <h2 id="grade" className="eyebrow">Grade an offer</h2>
        <form method="get" action={base} className="formgrid">
          <label className="field">Other team
            <select name="team" defaultValue={team}>{otherTeams.map((t) => <option key={t} value={t}>{teamName(l, t)}</option>)}</select>
          </label>
          <div className="row" style={{ alignItems: "flex-end" }}><button className="btn" type="submit" name="pick" value="1">Switch team</button></div>
          <label className="field">I give
            <select name="give" multiple size={10} defaultValue={give}>{[...mine].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id} disabled={protectedIds.includes(p.id)}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{mvLabel(p)}{protectedIds.includes(p.id) ? " · protected" : ""}</option>)}</select>
          </label>
          <label className="field">I get
            <select name="get" multiple size={10} defaultValue={get}>{[...theirs].sort((a, b) => sum(b.weekly) - sum(a.weekly)).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.positions[0]}) {sum(p.weekly).toFixed(0)}{mvLabel(p)}</option>)}</select>
          </label>
          <div className="row" style={{ alignItems: "flex-end" }}><button className="btn go" type="submit">Grade</button></div>
        </form>
        {gradeError ? <p className="flash bad">{gradeError}</p> : null}
        {graded ? (
          <div className="card stack-sm" style={{ borderColor: "var(--ink)" }}>
            <div style={{ fontSize: 18 }}><b className={graded.verdict === "accept" ? "good" : graded.verdict === "reject" ? "bad" : "warn"}>{graded.verdict.toUpperCase()}</b> · {graded.reason}</div>
            <div className="num">Me: {signed(graded.mine.delta)} over {graded.weeks} weeks ({signed(graded.mine.perWeek)}/week), roster {graded.mine.rosterAfter}</div>
            <div className="num">{teamName(l, team)}: {signed(graded.theirs.delta)} ({signed(graded.theirs.perWeek)}/week), roster {graded.theirs.rosterAfter}</div>
            {market ? <div className="muted">Market: I give {marketOf(give).toFixed(1)}, get {marketOf(get).toFixed(1)} (Yahoo&apos;s ranks on the rest-of-season curve, {market.version}, read {market.fetchedAt.slice(0, 10)})</div> : null}
            {graded.issues.map((i, k) => <div key={k} className="warn">{i}</div>)}
          </div>
        ) : null}
      </section>
      <section className="card tight" aria-labelledby="ideas">
        <h2 id="ideas" className="eyebrow" style={{ margin: "0 8px 8px" }}>Ideas · {snap.ideas.length}</h2>
        {snap.ideas.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>None clear the bar (helps me by 1.5+ points a week without hurting the other side; one-for-one and two-for-one).</p> : (
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Team</th><th scope="col">Shape</th><th scope="col">Give</th><th scope="col">Get</th><th scope="col" className="r">Me /wk</th><th scope="col" className="r">Them /wk</th>{withMarket ? <><th scope="col" className="r">Mkt give</th><th scope="col" className="r">Mkt get</th><th scope="col" className="r">P(accept)</th><th scope="col" className="r">EV</th><th scope="col">Tags</th></> : null}</tr></thead>
              <tbody>{snap.ideas.map((i, k) => (
                <tr key={k}>
                  <td><a href={`${base}?team=${i.team}&give=${i.offer.give.join(",")}&get=${i.offer.get.join(",")}`}>{teamName(l, i.team)}</a></td>
                  <td>{i.shape ?? "1-for-1"}</td>
                  <td>{i.giveNames.join(" + ")}</td><td>{i.getNames.join(" + ")}</td>
                  <td className="r">{signed(i.grade.mine.perWeek)}</td><td className="r">{signed(i.grade.theirs.perWeek)}</td>
                  {withMarket ? <><td className="r">{i.acceptance ? i.acceptance.marketGive.toFixed(0) : "–"}</td><td className="r">{i.acceptance ? i.acceptance.marketGet.toFixed(0) : "–"}</td><td className="r">{i.acceptance ? `${Math.round(100 * i.acceptance.pAccept)}%` : "–"}</td><td className="r">{i.acceptance ? i.acceptance.ev.toFixed(2) : "–"}</td><td>{i.tags?.join(", ") ?? ""}</td></> : null}
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <ul className="notes" style={{ margin: "8px 8px 0", paddingLeft: 18 }}>
          <li>One-for-one and two-for-one ideas (two of my depth players for one of theirs) are ranked in one list. A two-for-one leaves the other side one over the roster limit: they drop someone before it can go through.</li>
          {withMarket ? <li>Ideas are ordered by my gain × P(accept). P(accept) is the pre-registered prior (docs/MODEL.md item B): it orders ideas and removes none until it is refit from logged outcomes. Ideas where the other side would lose over 35% of market value are not listed (league-vote risk); 15-35% is tagged parity-band.</li> : null}
          {snap.notes.map((n, k) => <li key={k}>{n}</li>)}
        </ul>
      </section>
    </>
  );
}

/** The offers pending on Yahoo at the latest import, as the latest plan graded them. */
function IncomingOffers({ plan, l }: { plan: PlanSnap | undefined; l: RegisteredLeague }) {
  if (!plan) return null;
  const offers = plan.tradeOffers ?? [];
  const tone = (d: Incoming["decision"]) => (d === "accept" ? "good" : d === "reject" ? "bad" : "warn");
  return (
    <section className="card tight" aria-labelledby="offers">
      <h2 id="offers" className="eyebrow" style={{ margin: "0 8px 8px" }}>Offers pending on Yahoo · {offers.length}</h2>
      {offers.length === 0 ? <p className="empty" style={{ margin: "0 8px" }}>None at the latest plan ({when(plan.generatedAt)}).</p> : (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">From</th><th scope="col">I give</th><th scope="col">I get</th><th scope="col">Verdict</th><th scope="col" className="r">Me /wk</th><th scope="col" className="r">Them /wk</th></tr></thead>
            <tbody>{offers.map((o, k) => {
              const name = (id: string) => o.offer.names?.[id] ?? id;
              const give = o.graded?.giveNames ?? o.offer.give.map(name);
              const get = o.graded?.getNames ?? o.offer.get.map(name);
              const verdict = o.decision ? o.decision.toUpperCase() : o.graded ? "YOUR CALL" : "HOLD";
              return (
                <tr key={k}>
                  <td>{o.offer.otherTeamName ?? teamName(l, o.offer.otherTeam)}</td>
                  <td>{give.join(", ") || "nobody"}</td><td>{get.join(", ") || "nobody"}</td>
                  <td className="wrap-text"><b className={tone(o.decision)}>{verdict}</b>{o.matched ? ` · ${o.matched.kind} before${o.matched.note.date ? ` (${o.matched.note.date})` : ""}` : ""}<div className="muted" style={{ fontSize: 13 }}>{o.graded?.grade.reason ?? o.hold}</div>{o.graded?.grade.issues.map((i, j) => <div key={j} className="warn" style={{ fontSize: 13 }}>{i}</div>)}</td>
                  <td className="r">{o.graded ? signed(o.graded.grade.mine.perWeek) : "–"}</td><td className="r">{o.graded ? signed(o.graded.grade.theirs.perWeek) : "–"}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      <p className="notes" style={{ margin: "8px 8px 0" }}>REJECT and ACCEPT are what the plan recorded as a trade reply (in recommend mode you get the alert; an accept is sent only after your Approve). YOUR CALL is inside the ±2 / +1.5 band. HOLD could not be graded.</p>
    </section>
  );
}
