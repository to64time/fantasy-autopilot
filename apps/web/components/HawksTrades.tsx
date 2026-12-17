import { Why } from "@/components/Why";
import type { FodsCapPage, FodsRostersPage } from "@fa/connector-fods";
import { type RegisteredLeague, dpeInForce } from "@fa/db";
import type { RosPlayerValue } from "@fa/planner/nba-trade";
import { type TradeOffer, offerPath, offerTime, offerWhere, offersInOrder } from "@fa/planner/nba-trade-offers";
import { type OfferRow, type SentOffer, conflictLines, isSent } from "@fa/planner/nba-open-offers";
import type { BuyerRow, Buyers as BuyerScreens, DpePickups as DpePickupList } from "@fa/planner/nba-brainstorm";
import { counterPath } from "@fa/planner/nba-trade-inquiries";
import { actUrl } from "@/lib/act";
import { db } from "@/lib/db";
import { type TalkOffers, offerClosesOf, rowsOf } from "@/lib/open-offers";
import { CAP_BAND_LABEL, type CapFinding, type TradeCheck, WITHHOLD_READING_LABEL, type WithholdFit, money, pickLabel } from "@fa/rules";
import { ReadButton } from "@/components/ReadButton";
import { latestReadRequest, latestSnapshot, latestSnapshotFields, latestTeamSnapshot } from "@/lib/data";
import { signed, when } from "@/lib/format";
import { latestHawksPlan } from "@/lib/hawks";
import type { HawksLeagueSnapshot } from "@/lib/hawks-league";
import { pickTimelineNote } from "@fa/planner/nba-league";
import type { BoardCall, GoingRate } from "@fa/planner/nba-contracts";
import type { ResignChoice, ResignQuote } from "@fa/planner/nba-resign";
import { type BooksRow, type ContractFact, type DynastyPayload, type ResignLine, type TradeTeamInput, booksBySeason, booksChange, feeTableRows, gradeHawksTrade, offerCapTable, offerVersionIndex, pickKey, pickOwnerRanks, redTeamCase, verdictTone } from "@/lib/hawks-trade";
import { FINISH_KIND, type FinishSnapshot, tradeFinishEffect } from "@fa/planner/nba-finish-odds";
import { pickRankRatio } from "@fa/planner/nba-pick-ranks";
import { type TradeLotteryView, moved, tradeLotteryView } from "@/lib/finish-odds";
import { capRuleset } from "@/lib/rulesets";
import { dpesFor } from "@/lib/summer";

type Status = TradeTeamInput["players"][number]["status"];
type TeamValues = { teamId: string; teamName: string; date: string; model: string; ros: RosPlayerValue[]; players: Array<{ id: string; name: string; positions: string[]; status: Status }>; unmatched: string[]; generatedAt: string; dynasty?: DynastyPayload; picks?: Array<{ year: number; round: 1 | 2; from: string; fromTeamId?: string }> };
/** "2026-27" for 2027. */
const seasonLabel = (s: number) => `${s - 1}-${String(s % 100).padStart(2, "0")}`;
const list = (v: string | string[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
/** "12.15" ($M, as typed) → 12,150,000; anything else nothing. */
const millions = (v: string | string[] | undefined) => {
  const x = typeof v === "string" ? Number(v.replace(/[$,\sM]/gi, "")) : NaN;
  return Number.isFinite(x) && x > 0 ? Math.round(x * 1e6) : undefined;
};
/** "1000" or "$1,000" (dollars, as typed) → 1000; anything else nothing. */
const dollarsOf = (v: string | string[] | undefined) => {
  const x = typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  return Number.isFinite(x) && x > 0 ? Math.round(x) : undefined;
};
const easternToday = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
const HAWKS_FANTRAX_ID = "ey8ec4urmo1jpsti";

/**
 * The Hawks' Trades page (BUILD-QUEUE item 6): pick a team, read its roster from Fantrax on demand, give and get,
 * then the five-season dynasty grade (Kyle, Oct 27 2026; docs/NBA-DYNASTY.md), this season's grade (`gradeNbaTrade`,
 * as `pnpm hawks:trade`), the contracts and the league fee as facts, and the CBA salary check from FODS's salaries.
 * All from snapshots; nothing is sent anywhere.
 */
export async function HawksTrades({ l, q }: { l: RegisteredLeague; q: Record<string, string | string[] | undefined> }) {
  const base = `/l/${l.id}/trades`;
  const hawks = await latestHawksPlan(l.id);
  const plan = hawks?.plan;
  if (!plan?.ros?.length) return <p className="empty">No rest-of-season values yet: the Hawks plan run (9 AM Pacific) makes them.</p>;
  const myRos = plan.ros;
  const myId = plan.teamId ?? l.platformTeamId ?? HAWKS_FANTRAX_ID;
  const myName = plan.teams?.find((t) => t.id === myId)?.name ?? l.name;
  const teams = (plan.teams ?? []).filter((t) => t.id !== myId).sort((a, b) => a.name.localeCompare(b.name));
  // Trade offers on Slack (Kyle, Nov 25 2026: "Push + trade page"): the talk's `offers`, open ones first; Kyle's own in
  // his DMs and the conversations both ways make the open offers list (build E, Dec 3 2026: "Top of Trades page").
  // The buyer screen (build D, Dec 3 2026): the nightly brainstorm's every team for each player on the sell list.
  // The same-day refresh (build B, Dec 3 2026: "Button + auto on trades"): the button, its last read, the day's trades.
  const [talkOffers, closes, buyersSnap, refreshState, refreshLast, mapAt] = await Promise.all([
    latestSnapshotFields<TalkOffers, keyof TalkOffers>(l.id, "hawks-league-talk", ["offers", "sent", "offerThreads"]),
    offerClosesOf(db(), l.id),
    latestSnapshotFields<{ buyers: BuyerScreens; dpePickups?: DpePickupList }, "buyers" | "dpePickups">(l.id, "hawks-brainstorm", ["buyers", "dpePickups"]),
    latestSnapshot<RefreshStateView>(l.id, "hawks-refresh"),
    latestReadRequest(l.id, "league-refresh"),
    latestSnapshotFields<{ generatedAt: string }, "generatedAt">(l.id, "hawks-league", ["generatedAt"]),
  ]);
  const offers = offersInOrder(talkOffers?.payload.offers ?? []);
  const sent = talkOffers?.payload.sent ?? [];
  const rows = rowsOf(talkOffers?.payload, closes, new Date());
  const offerId = typeof q.offer === "string" ? q.offer : undefined;
  const offer: TradeOffer | SentOffer | undefined = offerId ? (offers.find((o) => o.id === offerId) ?? sent.find((o) => o.id === offerId)) : undefined;
  const asked = typeof q.team === "string" ? q.team : offer?.teamId;
  const team = teams.find((t) => t.id === asked) ?? (asked ? undefined : teams.find((t) => t.id === plan.matchup?.opponentTeamId));
  const [ownRead, last, capSnap, rostersSnap, leagueSnap, contractsSnap] = await Promise.all([
    team ? latestTeamSnapshot<TeamValues>(l.id, "hawks-team-values", team.id) : undefined,
    team ? latestReadRequest(l.id, "fantrax-team", team.id) : undefined,
    latestSnapshot<{ page: FodsCapPage; ruleset: unknown }>(l.id, "fods-my-team"),
    latestSnapshot<{ page?: FodsRostersPage; error?: string }>(l.id, "fods-rosters"),
    team ? latestSnapshot<HawksLeagueSnapshot>(l.id, "hawks-league") : undefined,
    // Kyle's compete season, for the brainstorm's "rising young player" rule on their side (Nov 5 2026); the board's
    // calls, deals, agents' quotes and going rate for re-sign or walk (build C, Dec 3 2026).
    team ? latestSnapshot<{ competeSeason?: number; cards?: Array<{ fantraxId?: string; kind: string; through?: string; call: BoardCall; quote?: ResignQuote }>; rate?: GoingRate }>(l.id, "hawks-contracts") : undefined,
  ]);
  // Their timeline on tonight's map: their side then counts as the brainstorm counts it (Kyle, Nov 5 2026).
  const theirTimeline = team ? leagueSnap?.payload.map.find((x) => x.teamId === team.id)?.timeline : undefined;
  // The team's own read, or tonight's league map when that is newer (it values every team the same way).
  const fromMap = team && leagueSnap?.payload.values[team.id] ? { payload: { ...leagueSnap.payload.values[team.id]!, generatedAt: leagueSnap.payload.generatedAt } as TeamValues, fetchedAt: leagueSnap.fetchedAt } : undefined;
  const values = fromMap && (!ownRead || fromMap.fetchedAt > ownRead.fetchedAt) ? fromMap : ownRead;
  const minePlayers: TradeTeamInput["players"] = plan.roster ?? [...plan.starters.map((s) => ({ id: s.id ?? s.name, name: s.name, status: "active" as Status })), ...plan.bench.map((b) => ({ id: b.id ?? b.name, name: b.name, status: (b.slot === "IR" ? "ir" : "reserve") as Status }))];
  const give = list(q.give), get = list(q.get), givePicks = list(q.picks), getPicks = list(q.tpicks);
  // Salary kept (withheld, CBA Pg. 5) on a player I give or one they give (Kyle's build A, Dec 3 2026).
  const keepId = typeof q.keep === "string" && q.keep ? q.keep : undefined;
  const keepAmount = millions(q.keepm);
  const tkeepId = typeof q.tkeep === "string" && q.tkeep ? q.tkeep : undefined;
  const tkeepAmount = millions(q.tkeepm);
  const keep = keepId && keepAmount ? { id: keepId, amount: keepAmount } : undefined;
  const theyKeep = tkeepId && tkeepAmount ? { id: tkeepId, amount: tkeepAmount } : undefined;
  // G-League cash both ways (CBA Pg. 6) and a sign-and-trade's new salary either way (Pg. 5-6; Kyle, Dec 5 2026).
  const cash = dollarsOf(q.cash);
  const theirCash = dollarsOf(q.tcash);
  const stId = typeof q.st === "string" && q.st ? q.st : undefined;
  const stAmount = millions(q.stm);
  const tstId = typeof q.tst === "string" && q.tst ? q.tst : undefined;
  const tstAmount = millions(q.tstm);
  const signAndTrade = stId && stAmount ? { id: stId, amount: stAmount } : undefined;
  const theySignAndTrade = tstId && tstAmount ? { id: tstId, amount: tstAmount } : undefined;
  // Re-sign or walk switched on this page (build C): "id:r" re-signs him, "id:w" lets him walk.
  const switches: Record<string, ResignChoice> = Object.fromEntries(list(q.rs).flatMap((x) => { const [id, c] = x.split(":"); return id && (c === "r" || c === "w") ? [[id, c === "r" ? "re-sign" : "walk"] as const] : []; }));
  // This trade's address with the kept amounts and the re-sign switches given (the links below build on it).
  const tradeHref = (o: { keep?: { id: string; amount: number }; theyKeep?: { id: string; amount: number }; switches: Record<string, ResignChoice> }) => {
    const u = new URLSearchParams();
    if (team) u.set("team", team.id);
    if (offerId) u.set("offer", offerId);
    for (const [k, v] of [["give", give], ["get", get], ["picks", givePicks], ["tpicks", getPicks]] as const) if (v.length) u.set(k, v.join(","));
    if (o.keep) { u.set("keep", o.keep.id); u.set("keepm", String(o.keep.amount / 1e6)); }
    if (o.theyKeep) { u.set("tkeep", o.theyKeep.id); u.set("tkeepm", String(o.theyKeep.amount / 1e6)); }
    if (cash) u.set("cash", String(cash));
    if (theirCash) u.set("tcash", String(theirCash));
    if (signAndTrade) { u.set("st", signAndTrade.id); u.set("stm", String(signAndTrade.amount / 1e6)); }
    if (theySignAndTrade) { u.set("tst", theySignAndTrade.id); u.set("tstm", String(theySignAndTrade.amount / 1e6)); }
    const rs = Object.entries(o.switches);
    if (rs.length) u.set("rs", rs.map(([id, c]) => `${id}:${c === "re-sign" ? "r" : "w"}`).join(","));
    return `${base}?${u.toString()}`;
  };
  // The same trade graded with an amount kept: the least-to-keep link.
  const keepHref = (who: "me" | "them", id: string, amount: number) => tradeHref({ keep: who === "me" ? { id, amount } : keep, theyKeep: who === "them" ? { id, amount } : theyKeep, switches });
  // The same trade with one player's re-sign or walk switched (build C: "show both numbers").
  const resignHref = (id: string, choice: ResignChoice) => tradeHref({ keep, theyKeep, switches: { ...switches, [id]: choice } });
  // The original team's rank on tonight's map prices a first this season or next (B2, nba-dynasty-v1.3, Nov 5 2026);
  // its timeline is a note beside every pick.
  const ownerRank = leagueSnap ? pickOwnerRanks(leagueSnap.payload.map, Object.values(leagueSnap.payload.values).map((v) => v.picks ?? [])) : undefined;
  const timelineOf = (fromTeamId: string | undefined, from: string) => {
    const t = leagueSnap?.payload.map.find((x) => x.teamId === fromTeamId || x.shortName === from || x.name.endsWith(from));
    return pickTimelineNote(t?.timeline, from);
  };
  const rosOf = (ros: readonly RosPlayerValue[], id: string) => ros.find((r) => r.id === id);
  const option = (p: { id: string; name: string; status: Status }, ros: readonly RosPlayerValue[], d?: DynastyPayload) => {
    const v = rosOf(ros, p.id);
    const dv = d?.values.find((x) => x.id === p.id);
    const later = dv && dv.later.length ? `, then ${dv.later[0]} → ${dv.later[dv.later.length - 1]}` : "";
    return `${p.name}${p.status === "minors" ? " (G-League)" : p.status === "ir" ? " (IR)" : ""} · ${v ? `ROS ${v.ros.toFixed(0)}` : dv ? "ROS 0" : "no value"}${later}${dv?.age !== undefined ? `, age ${dv.age}` : ""}`;
  };
  const pickValue = (p: { year: number; round: 1 | 2; from: string; fromTeamId?: string }) => {
    const row = plan.dynasty?.picks.find((x) => x.year === p.year && x.round === p.round);
    const first = row?.values.findIndex((v) => v > 0) ?? -1;
    const ratio = plan.dynasty ? pickRankRatio(plan.dynasty.pickRanks, p, plan.dynasty.currentSeason, ownerRank?.(p)) : 1;
    return row && first >= 0 ? ` · ${Math.round(row.values[first]! * ratio)} pts in ${seasonLabel(plan.dynasty!.currentSeason + first)}${ratio !== 1 ? ` (×${ratio} by their rank)` : ""}` : row ? " · beyond the window" : "";
  };
  const byRos = (ros: readonly RosPlayerValue[]) => (a: { id: string }, b: { id: string }) => (rosOf(ros, b.id)?.ros ?? -1) - (rosOf(ros, a.id)?.ros ?? -1);
  // The rules deployed with the site for the read's season, else the read's stored rules, never thrown on (audit section
  // 5, item 9): without them the salaries are not checked.
  const ruleset = capSnap ? capRuleset(capSnap.payload.ruleset, "fods-my-team read") : undefined;
  // An approved DPE until the trade deadline (the Cap tab; Kyle, Dec 5 2026: "Flag + use once approved").
  const dpe = ruleset?.cap ? dpeInForce({ dpes: await dpesFor(db(), l.id, ruleset.cap.season) }, { season: ruleset.cap.season, today: easternToday(new Date()) }) : undefined;
  // The DPE pickup list from the nightly brainstorm (Kyle, Dec 6 2026: "Add a DPE pickup list"), shown only while that
  // DPE is still approved and unused today: pressing Used or the deadline hides it before the next night's run.
  const snapPickups = buyersSnap?.payload.dpePickups;
  const pickups = snapPickups && (await dpeStillInForce(l.id, snapPickups.dpe.player)) ? snapPickups : undefined;
  // The offer's contracts for their side, from their newest cap table (every season), read before the Rosters page.
  const capTable = offer && team && offer.teamId === team.id ? offerCapTable(offer) : undefined;
  const result =
    values && (give.length || get.length || givePicks.length || getPicks.length)
      ? gradeHawksTrade({
          date: easternToday(new Date()),
          me: { name: myName, players: minePlayers, ros: myRos, cap: capSnap?.payload.page, dynasty: plan.dynasty },
          them: { name: values.payload.teamName, players: values.payload.players, ros: values.payload.ros, rosters: rostersSnap?.payload.page, dynasty: values.payload.dynasty, ...(values.payload.picks ? { picks: values.payload.picks } : {}), ...(theirTimeline ? { timeline: theirTimeline } : {}), ...(capTable ? { capTable } : {}) },
          ...(contractsSnap?.payload.competeSeason ? { competeSeason: contractsSnap.payload.competeSeason } : {}),
          ...(ownerRank ? { pickOwnerRank: ownerRank } : {}),
          give,
          get,
          givePicks,
          getPicks,
          ruleset,
          ...(keep ? { keep } : {}),
          ...(theyKeep ? { theyKeep } : {}),
          ...(cash ? { cash } : {}),
          ...(theirCash ? { theirCash } : {}),
          ...(signAndTrade ? { signAndTrade } : {}),
          ...(theySignAndTrade ? { theySignAndTrade } : {}),
          ...(dpe ? { dpe } : {}),
          // Re-sign or walk (build C, Dec 3 2026): the board's calls and rate, tonight's deal ends, the switches here.
          resign: { ...(contractsSnap?.payload.cards ? { cards: contractsSnap.payload.cards } : {}), ...(contractsSnap?.payload.rate ? { rate: contractsSnap.payload.rate } : {}), ...(leagueSnap?.payload.resign ? { through: leagueSnap.payload.resign.through } : {}), switches },
        })
      : undefined;
  const competeSeason = contractsSnap?.payload.competeSeason;
  // The lottery effect (Kyle, Nov 30 2026: "build the lottery effect into trade grades"): the season played out with and
  // without the trade on tonight's finish-odds inputs, the same runs both ways. Facts beside the grade, not in it.
  let lottery: TradeLotteryView | undefined;
  let lotteryNote: string | undefined;
  if (result && team) {
    const finish = await latestSnapshot<FinishSnapshot>(l.id, FINISH_KIND);
    const f = finish?.payload;
    if (!f?.inputs) lotteryNote = "The lottery effect needs tonight's finish odds with their inputs (the nightly league sweep, once the worker runs the version that saves them).";
    else if (!ruleset) lotteryNote = "The lottery effect needs the lineup rules from a FODS read.";
    else {
      try {
        const eff = tradeFinishEffect({ inputs: f.inputs, ruleset, c: f.c, tau: f.tau, trade: { a: f.myTeamId, b: team.id, aGives: give, bGives: get } });
        const year = f.seasonEnds ? Number(f.seasonEnds.slice(0, 4)) : (f.picks[0]?.year ?? 0);
        const giveCodes = (capSnap?.payload.page.picks ?? []).filter((p) => givePicks.includes(pickKey(p)) && p.year === year && p.round === 1).map((p) => p.from);
        const getFirsts = (values?.payload.picks ?? []).filter((p) => getPicks.includes(pickKey(p)) && p.year === year && p.round === 1);
        lottery = tradeLotteryView({ before: eff.before, after: eff.after, myTeamId: f.myTeamId, theirTeamId: team.id, myFirsts: f.picks, giveCodes, getFirsts, year });
        lotteryNote = `${lottery.sims.toLocaleString("en-US")} seasons each way from tonight's finish odds (rosters as read ${when(finish!.fetchedAt)}), the same draws with and without the trade; picks after #1 assume every pick is drawn by the balls.`;
      } catch (e) {
        lotteryNote = `The lottery effect failed: ${(e as Error).message}`;
      }
    }
  }
  const books = result ? booksBySeason(result.contracts) : [];
  const ages = new Map((values?.payload.dynasty?.values ?? []).filter((v) => v.age !== undefined).map((v) => [v.id, v.age!]));
  const redTeam = result && values ? redTeamCase({ result, books, theirName: values.payload.teamName, ...(competeSeason ? { competeSeason } : {}), ...(ruleset?.cap ? { cap: ruleset.cap } : {}), ages, ...(offer && offer.teamId === team?.id ? { notes: offer.notes, unresolved: offer.unresolved } : {}) }) : [];
  // Every pick in the trade with its original team, named from tonight's map.
  const teamOfCode = (code: string, id?: string) => leagueSnap?.payload.map.find((x) => x.teamId === id || x.shortName === code)?.name;
  const tradePicks = [
    ...(capSnap?.payload.page.picks ?? []).filter((p) => givePicks.includes(pickKey(p))).map((p) => ({ side: "give" as const, label: pickLabel(p), from: teamOfCode(p.from) })),
    ...(values?.payload.picks ?? []).filter((p) => getPicks.includes(pickKey(p))).map((p) => ({ side: "get" as const, label: pickLabel(p), from: teamOfCode(p.from, p.fromTeamId) })),
  ];
  return (
    <>
      {rows.length ? <OpenOffers rows={rows} current={offer?.id} league={l.id} /> : offers.length ? <OfferList offers={offers} current={offer?.id} league={l.id} /> : null}
      <p className="notes">Rest-of-season values from the Hawks plan of {when(hawks!.fetchedAt)} ({plan.model}); salaries from FODS {capSnap ? `read ${when(capSnap.fetchedAt)}` : "not read yet"}. Nothing here sends anything: you post a trade on WordPress and make it on Fantrax yourself.</p>
      {offerId && !offer ? <p className="empty">That offer is no longer in League talk (it keeps the last 30 days).</p> : null}
      {offer ? <OfferBlock offer={offer} current={offerVersionIndex(offer, { give, get, givePicks, getPicks })} base={l.id} /> : null}
      <section className="card stack-sm" aria-labelledby="grade">
        <h2 id="grade" className="eyebrow">Grade a trade</h2>
        <form method="get" action={base} className="row" style={{ alignItems: "flex-end" }}>
          <label className="field">Other team
            <select name="team" defaultValue={team?.id ?? ""}>
              <option value="" disabled>Pick a team</option>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}{t.id === plan.matchup?.opponentTeamId ? " (this matchup)" : ""}</option>)}
            </select>
          </label>
          <button className="btn" type="submit">Switch team</button>
        </form>
        {team ? (
          <>
            <ReadButton kind="fantrax-team" target={team.id} label={team.name} back={base} last={last} cta={values ? `Read ${team.name} again` : `Read ${team.name} from Fantrax`} />
            {values ? <p className="notes">{team.name}&apos;s roster read {when(values.fetchedAt)}{values === fromMap ? " (tonight's league map)" : ""}{values.payload.unmatched.length ? `; no ESPN match (valued at 0): ${values.payload.unmatched.join(", ")}` : ""}.</p> : <p className="empty">{team.name}&apos;s roster has not been read yet: the button reads it from Fantrax (about a minute; one Browserless connection).</p>}
          </>
        ) : null}
        {team && values ? (
          <form method="get" action={base} className="formgrid">
            <input type="hidden" name="team" value={team.id} />
            {Object.keys(switches).length ? <input type="hidden" name="rs" value={Object.entries(switches).map(([id, c]) => `${id}:${c === "re-sign" ? "r" : "w"}`).join(",")} /> : null}
            <label className="field">I give
              <select name="give" multiple size={10} defaultValue={give}>{[...minePlayers].sort(byRos(myRos)).map((p) => <option key={p.id} value={p.id}>{option(p, myRos, plan.dynasty)}</option>)}</select>
            </label>
            <label className="field">I get
              <select name="get" multiple size={10} defaultValue={get}>{[...values.payload.players].sort(byRos(values.payload.ros)).map((p) => <option key={p.id} value={p.id}>{option(p, values.payload.ros, values.payload.dynasty)}</option>)}</select>
            </label>
            {capSnap?.payload.page.picks.length ? (
              <label className="field">My picks I give
                <select name="picks" multiple size={10} defaultValue={givePicks}>{capSnap.payload.page.picks.map((p) => <option key={pickKey(p)} value={pickKey(p)}>{pickLabel(p)}{p.tradeable === false ? " · locked (Stepien)" : ""}{pickValue(p)}</option>)}</select>
              </label>
            ) : null}
            {values.payload.picks?.length ? (
              <label className="field">Their picks I get
                <select name="tpicks" multiple size={10} defaultValue={getPicks}>{values.payload.picks.map((p) => <option key={pickKey(p)} value={pickKey(p)}>{pickLabel(p)}{pickValue(p)} · {timelineOf(p.fromTeamId, p.from)}</option>)}</select>
              </label>
            ) : null}
            <label className="field">I keep (salary withheld)
              <select name="keep" aria-label="The player whose salary I keep" defaultValue={keepId ?? ""}><option value="">Nobody</option>{[...minePlayers].sort(byRos(myRos)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input name="keepm" inputMode="decimal" aria-label="Salary I keep, in $M this season" placeholder="$M this season, e.g. 12.15" defaultValue={keepAmount ? String(keepAmount / 1e6) : ""} />
            </label>
            <label className="field">They keep (salary withheld)
              <select name="tkeep" aria-label="The player whose salary they keep" defaultValue={tkeepId ?? ""}><option value="">Nobody</option>{[...values.payload.players].sort(byRos(values.payload.ros)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input name="tkeepm" inputMode="decimal" aria-label="Salary they keep, in $M this season" placeholder="$M this season" defaultValue={tkeepAmount ? String(tkeepAmount / 1e6) : ""} />
            </label>
            {/* No G-League cash fields: cash is no trade asset in this league (Kyle, Dec 6 2026); an old link's cash is still checked (illegal). */}
            <label className="field">Sign-and-trade: I sign and send (offseason)
              <select name="st" aria-label="The player I sign and send" defaultValue={stId ?? ""}><option value="">Nobody</option>{[...minePlayers].sort(byRos(myRos)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input name="stm" inputMode="decimal" aria-label="My sign-and-trade's new salary, in $M, first year" placeholder="new salary $M, first year" defaultValue={stAmount ? String(stAmount / 1e6) : ""} />
            </label>
            <label className="field">Sign-and-trade: they sign and send
              <select name="tst" aria-label="The player they sign and send" defaultValue={tstId ?? ""}><option value="">Nobody</option>{[...values.payload.players].sort(byRos(values.payload.ros)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input name="tstm" inputMode="decimal" aria-label="Their sign-and-trade's new salary, in $M, first year" placeholder="new salary $M, first year" defaultValue={tstAmount ? String(tstAmount / 1e6) : ""} />
            </label>
            <div className="row" style={{ alignItems: "flex-end" }}><button className="btn go" type="submit">Grade</button></div>
          </form>
        ) : null}
        {result ? <TradeResult result={result} keepHref={keepHref} resignHref={resignHref} theirName={values!.payload.teamName} timelineOf={timelineOf} books={books} redTeam={redTeam} picks={tradePicks} capTableAt={capTable?.at} competeSeason={competeSeason} {...(lottery ? { lottery } : {})} {...(lotteryNote ? { lotteryNote } : {})} /> : null}
      </section>
      <LeagueRefresh state={refreshState?.payload} last={refreshLast} mapAt={mapAt?.fetchedAt} base={base} now={new Date()} />
      {pickups ? <DpePickups pickups={pickups} at={buyersSnap!.fetchedAt} league={l.id} /> : null}
      {buyersSnap?.payload.buyers?.screens.length ? <Buyers buyers={buyersSnap.payload.buyers} sell={typeof q.sell === "string" ? q.sell : undefined} at={buyersSnap.fetchedAt} base={base} league={l.id} /> : null}
      <ul className="notes">
        <li>The verdict is five seasons (this one and four more, weighted 0.5 / 0.7 / 0.9 / 1.0 / 1.0 from this season, your Oct 31 choice, so the 2029-30 push counts most; the grade by the old weights, each season × 0.9 of the one before, is shown under it): each season lineup-weighted (the top 6 in full, the rest × 0.3), this season from the rest-of-season values, later ones from the aging curve (age and the last three seasons) or a rookie&apos;s draft slot; accept at +0.5 points a game across the window, reject at −0.5 (docs/NBA-DYNASTY.md). This season alone is shown beside it, the same numbers as <code>pnpm hawks:trade</code>. Contracts and the league fee are facts, not in the verdict; the salary check is the CBA&apos;s.</li>
        <li>Their column&apos;s per-game figure counts their side the way the Brainstorm does (since Nov 5 2026): by their own timeline on tonight&apos;s league map (contender × 0.5 a season, the middle × 0.8, rebuilder × 0.9), with their picks and rising young players (25 or under, worth their pace in 2029-30) at the league&apos;s × 0.9, since a contender can flip them. Before tonight&apos;s map exists for them, by your weights. The by-season rows are the plain change.</li>
        <li>Picks you send are valued by their round from their rookie season on: since Nov 5 2026 (nba-dynasty-v1.2) by the spread of the round&apos;s real outcomes in a lineup, worth more than the average pick because a first is sometimes a starter (docs/BRAINSTORM-STUDY.md → B1); a pick beyond the window counts 0 here.{plan.dynasty ? "" : " No dynasty values on this plan yet: the next Hawks plan run makes them."}</li>
        <li>{values?.payload.picks?.length ? `${team?.name ?? "Their"} picks come from Fantrax's roster answer (read ${when(values.fetchedAt)}), valued the same way; the Stepien rule is checked on both sides. The note beside each pick is the original team's timeline on tonight's map. A pick in this season's draft or next season's is priced by the original team's rank on that map (since Nov 5 2026: a top-5 team's first ×0.62 this season, a bottom-5 team's ×1.32; seconds ×0.70 to ×1.20; from NBA seasons 2005-2026, the 3-2-1 lottery and its second-round order; docs/BRAINSTORM-STUDY.md → B2); picks further out keep the round's value.` : "Their picks are not in this read yet (reads since Oct 28 2026 carry them: read the team again); the Stepien rule is checked for the picks you send."}</li>
        {rostersSnap?.payload.error ? <li className="warn">FODS&apos;s Rosters page: {rostersSnap.payload.error}</li> : null}
      </ul>
    </>
  );
}

/** Whether the DPE for `player` is approved and unused today (any season on record; its `until` is the deadline). */
async function dpeStillInForce(leagueId: string, player: string): Promise<boolean> {
  const today = easternToday(new Date());
  const dpes = await dpesFor(db(), leagueId, undefined);
  return dpes.some((r) => r.player === player && dpeInForce({ dpes: [r] }, { season: r.season, today })?.player === player);
}

/**
 * The DPE pickup list (Kyle, Dec 6 2026: "Add a DPE pickup list"): the league's players on an expiring contract below
 * the approved DPE that the CBA's check passes taken alone, ranked by what they add to my lineup this season. Each links
 * to its grade on this page with nothing sent. Page only; nothing is sent.
 */
export function DpePickups({ pickups, at, league }: { pickups: DpePickupList; at: Date; league: string }) {
  const d = pickups.dpe;
  return (
    <section id="dpe-pickups" className="card stack-sm" aria-labelledby="dpe-pickups-h">
      <h2 id="dpe-pickups-h" className="eyebrow">DPE pickups · {d.player}&apos;s {money(d.amount)} · {pickups.rows.length}</h2>
      {pickups.rows.length ? (
        <ul className="plain stack-sm">
          {pickups.rows.map((r) => (
            <li key={`${r.teamId}-${r.id}`} className="stack-sm" style={{ gap: 4, overflowWrap: "anywhere", paddingBottom: 8, borderBottom: "1px solid var(--line)" }}>
              <div>
                <a href={counterPath(r.teamId, { give: [], get: [r.id] }, league)}><b>{r.name}</b></a> <span className="muted">· {r.teamName} · {money(r.salary)}{r.through ? `, ends ${r.through}` : ", deal end not read"}</span>{" "}
                <span className={`tag${r.verdict === "legal" ? " good" : " warn"}`}>{r.verdict === "legal" ? "Legal under the DPE" : "Unclear"}</span>
              </div>
              <div className="muted" style={{ fontSize: 14 }}>you {signed(r.mePerGame, 2)} a game this season · them {signed(r.themPerGame, 2)}{r.verdict !== "legal" && r.note ? ` · ${r.note}` : ""}</div>
            </li>
          ))}
        </ul>
      ) : <p className="empty">No expiring contract below {money(d.amount)} adds a tenth of a point a game to your lineup this season.</p>}
      <p className="notes">From the nightly brainstorm of {when(at)}. Every other team&apos;s player on a contract below the DPE that ends this season, taken alone with nothing sent (CBA Pg. 10: one player, an expiring contract, never combined with another tool), best for your lineup this season first; a deal end the cap tables have not read is &ldquo;unclear&rdquo; until you confirm it ends this season. Their figure is the Brainstorm&apos;s; what they ask for him (a second, nothing) is yours to agree. You need an open roster spot, and the DPE is used once he arrives: press Used on the Cap tab. Shown while the DPE is approved and unused, until the trade deadline.{pickups.skipped ? ` ${pickups.skipped} more below it add under a tenth of a point a game this season or fail the check.` : ""}</p>
    </section>
  );
}

const DEAL_TAG: Record<BuyerRow["deal"], { text: string; tone: string }> = { expected: { text: "Even for them", tone: " good" }, "best-for-you": { text: "Costs them", tone: " warn" }, none: { text: "No deal", tone: "" } };

/**
 * The buyer screen (Kyle's build D, Dec 3 2026: "Trades page section", "Picks first", "Sell list, nightly", "Page
 * only"): for the player picked from the sell list, every team, from the nightly brainstorm. Deals that cost the team
 * nothing come first, then the best for Kyle where none does, then the teams with no deal and why; within each, more
 * firsts back, then the picks' value, then Kyle's gain after salary. Each deal links to its grade on this page.
 */
export function Buyers({ buyers, sell, at, base, league }: { buyers: BuyerScreens; sell?: string; at: Date; base: string; league: string }) {
  const screen = buyers.screens.find((x) => x.focus.id === sell) ?? buyers.screens[0]!;
  const teamOf = new Map(buyers.teams.map((t) => [t.teamId, t]));
  const f = screen.focus;
  const even = screen.rows.filter((r) => r.deal === "expected").length;
  const withFirst = screen.rows.filter((r) => r.deal === "expected" && r.firsts > 0).length;
  const row = (r: BuyerRow) => {
    const t = teamOf.get(r.teamId);
    const v = r.version;
    const free = (t?.picks ?? []).filter((p) => !p.locked);
    const locked = (t?.picks ?? []).filter((p) => p.locked === "stepien");
    return (
      <li key={r.teamId} className="stack-sm" style={{ gap: 4, overflowWrap: "anywhere", paddingBottom: 8, borderBottom: "1px solid var(--line)" }}>
        <div>
          <b>{t?.name ?? r.teamId}</b> <span className={`tag${DEAL_TAG[r.deal].tone}`}>{DEAL_TAG[r.deal].text}</span>
          <span className="muted"> · {t?.timeline}{t?.needs.length ? ` · needs ${t.needs.join(", ")}` : " · no need on the map"}{r.fits.length ? ` (${f.name} plays ${r.fits.join(", ")})` : ""}{t?.band ? ` · ${CAP_BAND_LABEL[t.band]}` : ""}</span>
        </div>
        {v ? (
          <div>
            <a href={counterPath(r.teamId, v, league)}>{v.giveNames.join(" + ")} for {v.getNames.join(" + ")}</a>
            {v.withheld ? <span className="warn"> · you keep {money(v.withheld.amount)} of {v.withheld.name}&apos;s salary (ask the commissioner how it counts)</span> : null}
            <span className="muted"> · you {signed(r.me, 2)} a game{v.mePerGameNet !== undefined ? " after salary" : ""} · them {signed(v.themPerGame, 2)} · salary {v.salary.verdict}{r.payrollAfter !== undefined ? ` · their payroll after ${money(r.payrollAfter)}${r.bandAfter ? ` (${CAP_BAND_LABEL[r.bandAfter]})` : ""}` : ""}</span>
          </div>
        ) : null}
        {r.reason ? <div className="muted" style={{ fontSize: 14 }}>{r.reason}</div> : null}
        {v && v.salary.verdict !== "legal" && v.salary.note ? <div className="muted" style={{ fontSize: 14 }}>Salary: {v.salary.note}</div> : null}
        <div className="muted" style={{ fontSize: 14 }}>
          Picks it can trade: {free.length ? free.map((p) => p.name).join(", ") : "none"}{locked.length ? `; locked alone (Stepien): ${locked.map((p) => p.name).join(", ")}` : ""}
        </div>
        {r.takeBack.length ? <div className="muted" style={{ fontSize: 14 }}>Salary back that works alone: {r.takeBack.map((b) => `${b.name} (${money(b.salary)}${b.expiring ? ", expiring" : b.through ? `, through ${b.through}` : ""}${b.verdict === "unclear" ? ", unclear" : ""})`).join(", ")}</div> : null}
        {t?.shopping.length ? <div className="muted" style={{ fontSize: 14 }}>Shopping on Slack: {t.shopping.join(", ")}</div> : null}
        {r.notes.map((n, k) => <div key={k} className="muted" style={{ fontSize: 14 }}>{n}</div>)}
      </li>
    );
  };
  return (
    <section id="buyers" className="card stack-sm" aria-labelledby="buyers-h">
      <h2 id="buyers-h" className="eyebrow">Buyers · {f.name} · {even} of {screen.rows.length} teams even{withFirst ? `, ${withFirst} with a first back` : ""}</h2>
      <form method="get" action={`${base}#buyers`} className="row" style={{ alignItems: "flex-end" }}>
        <label className="field">Player you sell
          <select name="sell" defaultValue={f.id}>{buyers.screens.map((x) => <option key={x.focus.id} value={x.focus.id}>{x.focus.name}{x.focus.salary ? ` · ${money(x.focus.salary)}` : ""}{x.focus.through ? ` through ${x.focus.through}` : ""}</option>)}</select>
        </label>
        <button className="btn" type="submit">Show buyers</button>
      </form>
      <p className="notes">{f.name}{f.salary ? `: ${money(f.salary)}${f.through ? ` through ${f.through}` : ""}` : ""}{f.positions?.length ? `, plays ${f.positions.join(", ")}` : ""}. From the nightly brainstorm of {when(at)}.</p>
      <ul className="plain stack-sm">{screen.rows.map(row)}</ul>
      <p className="notes">Every team for each player on your sell list (the contracts ending this season and the names in front-office.json), not only the best three the Brainstorm keeps. Picks first: a deal that leaves the team even comes first, ranked by firsts back, then the picks&apos; value, then your gain a game (after salary when salary is weighed); then the best one for you where none leaves them even (as an inquiry&apos;s counter finds it); then the teams with no deal and why. Their per-game figure is the Brainstorm&apos;s (their timeline&apos;s window, picks and rising young players at the league&apos;s). &ldquo;Picks it can trade&rdquo; counts each pick sent alone; two firsts together can still break the Stepien rule. &ldquo;Salary back&rdquo; lists their players whose salary alone passes the CBA&apos;s check for him, expiring first. Nothing is sent from here.</p>
    </section>
  );
}

/** The worker's `hawks-refresh` state (apps/worker/src/lib/hawks-refresh.ts), the part the page shows. */
export interface RefreshStateView {
  day: string;
  auto: number;
  trades: Array<{ postId: string; at: string; line: string; status: "seen" | "pending" | "requested" | "capped" | "covered"; attempts: number; covered?: { at: string; by: "refresh" | "nightly"; reflected?: boolean; notYet?: string[] }; last?: { at: string; reflected?: boolean; notYet?: string[] }; pushed?: string }>;
}

/** What became of a feed trade, in a few words. */
export function refreshStatus(t: RefreshStateView["trades"][number]): string {
  const seen = t.last ?? t.covered;
  const by = t.covered?.by === "nightly" ? "the nightly sweep" : "a refresh";
  switch (t.status) {
    case "seen":
      return "before the refresh started";
    case "requested":
      return "refresh asked for";
    case "capped":
      return "not refreshed (two today already): tonight's sweep";
    case "pending":
      return t.attempts ? `Fantrax did not show it at ${offerTime(seen!.at)} (${seen?.notYet?.join(", ")} still with the old team): read again at a later hourly read` : "waiting for a refresh";
    default:
      return seen?.reflected === false ? `read by ${by}, ${offerTime(seen.at)}; Fantrax did not show it yet (tonight's sweep reads it again)` : `read by ${by}, ${offerTime(seen!.at)}${seen?.reflected ? ", on Fantrax" : ""}`;
  }
}

/** "Rosters and payrolls": the nightly map's time, the refresh button and the trades of the last days (build B). */
export function LeagueRefresh({ state, last, mapAt, base, now }: { state?: RefreshStateView; last?: Parameters<typeof ReadButton>[0]["last"]; mapAt?: Date; base: string; now: Date }) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
  const trades = (state?.trades ?? []).filter((t) => t.status !== "seen").slice(-5).reverse();
  const used = state?.day === day ? state.auto : 0;
  return (
    <section id="refresh" className="card stack-sm" aria-labelledby="refresh-h">
      <h2 id="refresh-h" className="eyebrow">Rosters and payrolls{mapAt ? ` · read ${when(mapAt)}` : ""}</h2>
      <ReadButton kind="league-refresh" label="every roster and payroll" back={`${base}#refresh`} last={last} cta="Refresh rosters and payrolls" />
      {trades.length ? (
        <ul className="plain stack-sm">
          {trades.map((t) => (
            <li key={t.postId}>
              <div>{t.line}</div>
              <div className="muted" style={{ fontSize: 14 }}>{offerTime(t.at)} · {refreshStatus(t)}{t.pushed ? " · pushed" : ""}</div>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="notes">Every roster, payroll, the league map, the buyers and the ideas are read every night. A trade in #woj-bombs reads them again in the day, about five minutes after the hourly Slack read sees it ({used} of 2 automatic refreshes today; never in the hour before your first tip-off), and pushes only when it is with a team you have an open offer with. The button reads them now (FODS&apos;s salaries, then every Fantrax roster; about 3-4 Browserless units).</p>
    </section>
  );
}

/** A contract year's kind as FODS colours it: an option, a cap hold, a qualifying offer, a free-agent year. */
const KIND_LABEL: Record<string, string> = { "team-option": "team option", "player-option": "player option", "qualifying-offer": "qualifying offer", "qo-extended": "QO extended", "cap-hold": "cap hold", "ufa-year": "UFA", delayed: "delayed" };
const SOURCE_LABEL: Record<NonNullable<ContractFact["source"]>, string> = { "my-team": "FODS My Team", "cap-table": "FODS cap table", rosters: "FODS Rosters page, this season only" };

/** The offer from Slack: Kyle's replies first (the latest on top) when he has answered, the post, its versions as links, the notes. */
export function OfferBlock({ offer, current, base }: { offer: TradeOffer | SentOffer; current: number; base: string }) {
  const versionText = (v: TradeOffer["versions"][number]) => `You get ${[...v.getNames, ...v.unresolvedPicks.filter((u) => u.side === "get").map((u) => `"${u.text}"`)].join(" + ")} for ${[...v.giveNames, ...v.unresolvedPicks.filter((u) => u.side === "give").map((u) => `"${u.text}"`)].join(" + ")}`;
  const loosePicks = [...new Map(offer.versions.flatMap((v) => v.unresolvedPicks).map((u) => [u.text, u])).values()];
  const mine = isSent(offer);
  // The latest word on it first: Kyle's answers to theirs ("no thanks…" after "I'll look into it"), theirs to his.
  const replies = [...(mine ? (offer.answers ?? []) : (offer.replies ?? (offer.reply ? [offer.reply] : [])))].reverse();
  return (
    <section id="offer" className="card stack-sm" aria-labelledby="offer-h">
      {replies.length ? (
        <div className="flash stack-sm" style={{ gap: 4, background: "var(--chip)", overflowWrap: "anywhere" }}>
          {replies.map((r, k) => <div key={r.id}>{k === 0 ? (mine ? `${offer.teamName} answered` : "You replied") : "Earlier,"} {offerTime(r.at)}: &ldquo;{r.text.trim()}&rdquo;{r.permalink ? <> · <a href={r.permalink}>Slack</a></> : null}</div>)}
        </div>
      ) : null}
      <h2 id="offer-h" className="eyebrow">{mine ? `Your offer to ${offer.teamName}` : `Offer from ${offer.teamName}`} on Slack, {offerTime(offer.at)}</h2>
      <blockquote style={{ margin: 0, paddingLeft: 12, borderLeft: "3px solid var(--line)", whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{offer.text.replace(/\n{2,}/g, "\n")}</blockquote>
      <div className="muted" style={{ fontSize: 14 }}>{mine ? `You, in your DM with ${offer.teamName}` : `${offer.author} ${offerWhere(offer)}`}{offer.permalink ? <> · <a href={offer.permalink}>Open it in Slack</a></> : null}</div>
      <ol className="stack-sm" style={{ margin: 0, paddingLeft: 22 }}>
        {offer.versions.map((v, k) => (
          <li key={k} style={{ overflowWrap: "anywhere" }}>{k === current ? <b>{versionText(v)} (graded below)</b> : <a href={offerPath(offer, k, base)}>{versionText(v)}</a>}</li>
        ))}
      </ol>
      {offer.capped ? <div className="warn">The post has {offer.capped.of} versions; the first {offer.versions.length} are here.</div> : null}
      {offer.notes.map((n, k) => <div key={k}><span className="tag warn">Timing</span> {n.about ? `${n.about}: ` : ""}{n.text}</div>)}
      {offer.typos.map((t, k) => <div key={k} className="muted">Read &ldquo;{t.written}&rdquo; as {t.name} (one letter off, the only fit on the two rosters).</div>)}
      {offer.unresolved.map((u, k) => <div key={k} className="warn">Not matched, left out: &ldquo;{u.text}&rdquo; ({u.why}).</div>)}
      {loosePicks.map((u, k) => <div key={k} className="warn">Pick not pinned down, left out of the grade: &ldquo;{u.text}&rdquo; ({u.why}).</div>)}
      {offer.contractsNote ? <div className="notes">{offer.contractsNote}</div> : null}
    </section>
  );
}

/** One side of an offer's first version for a row: the names, then any pick not pinned down as written. */
function sideText(o: Pick<TradeOffer, "versions">, side: "give" | "get"): string {
  const v = o.versions[0];
  if (!v) return "?";
  const names = side === "give" ? v.giveNames : v.getNames;
  return [...names, ...v.unresolvedPicks.filter((u) => u.side === side).map((u) => `"${u.text}"`)].join(" + ") || "nothing";
}

const clip = (text: string, n = 140) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const STATUS_LABEL: Record<OfferRow["status"], string> = { open: "Open", done: "Done", dead: "Dead", quiet: "Quiet 7 days" };

/**
 * The open offers list (build E; Kyle, Dec 3 2026: "Top of Trades page", "Button + 7 days quiet", "Page + push on
 * reply"): one row per trade conversation on Slack, both ways, open ones first with whose move it is and any Hawks player
 * or pick also in another open offer; Done or Dead closes a row until a newer offer, seven quiet days close it on their
 * own, and closed rows stay below. Each row links to its grade.
 */
export function OpenOffers({ rows, current, league }: { rows: OfferRow[]; current?: string; league: string }) {
  const open = rows.filter((r) => r.status === "open");
  const closed = rows.filter((r) => r.status !== "open");
  const conflicted = open.filter((r) => r.conflicts.length).length;
  const row = (r: OfferRow, closedRow: boolean) => {
    const o = r.offer;
    const last = r.thread.last;
    return (
      <li key={r.thread.key} className="stack-sm" style={{ gap: 4, overflowWrap: "anywhere", paddingBottom: 8, borderBottom: "1px solid var(--line)" }}>
        <div>
          <b>{r.thread.teamName}</b>{" "}
          {closedRow ? <span className="tag">{STATUS_LABEL[r.status]}{r.closed ? ` ${offerTime(r.closed.at)}` : ""}</span> : <span className={`tag${r.move === "me" ? " warn" : ""}`}>{r.move === "me" ? "Your move" : "Waiting on them"}</span>}
          {o?.id === current ? <span className="muted"> · shown below</span> : null}
        </div>
        {o ? (
          <div>
            <a href={offerPath(o, 0, league)}>{r.by === "me" ? "You offered" : "They offered"}: you give {sideText(o, "give")} · you get {sideText(o, "get")}</a>
            <span className="muted"> · {offerTime(o.at)}{o.versions.length > 1 ? ` · ${o.capped?.of ?? o.versions.length} versions` : ""}</span>
          </div>
        ) : <div className="muted">The newest offer here is no longer in League talk.</div>}
        {last.id !== o?.id ? <div className="muted" style={{ fontSize: 14 }}>Last: {last.by === "me" ? "you" : r.thread.teamName}, {offerTime(last.at)}: &ldquo;{clip(last.text)}&rdquo;{last.permalink ? <> · <a href={last.permalink}>Slack</a></> : null}</div> : null}
        {closedRow && r.closed?.note ? <div className="muted" style={{ fontSize: 14 }}>Closed by {r.closed.note}</div> : null}
        {conflictLines(r).map((line, k) => <div key={k} className="warn">{line}</div>)}
        <form action={actUrl("closeOfferAction")} method="post" className="row" style={{ gap: 8 }}>
          <input type="hidden" name="league" value={league} />
          <input type="hidden" name="key" value={r.thread.key} />
          {closedRow ? (r.status === "quiet" ? null : <button type="submit" name="how" value="open" className="btn">Reopen</button>) : (
            <>
              <button type="submit" name="how" value="done" className="btn">Done</button>
              <button type="submit" name="how" value="dead" className="btn">Dead</button>
            </>
          )}
        </form>
      </li>
    );
  };
  return (
    <section id="offers" className="card stack-sm" aria-labelledby="offers-h">
      <h2 id="offers-h" className="eyebrow">Open offers · {open.length}{conflicted ? ` · ${conflicted} with a player offered elsewhere` : ""}</h2>
      {open.length ? <ul className="plain stack-sm">{open.map((r) => row(r, false))}</ul> : <p className="empty">No open offer on Slack.</p>}
      {closed.length ? (
        <details>
          <summary>Closed · {closed.length}</summary>
          <ul className="plain stack-sm" style={{ marginTop: 8 }}>{closed.map((r) => row(r, true))}</ul>
        </details>
      ) : null}
      <p className="notes">Your offers are read from your DMs, theirs from DMs and trade-block posts, both from the hourly Slack read. Done or Dead closes a row until a newer offer comes in that conversation; a row with no post from either side for 7 days closes on its own. A trade in the feed closes the offers it settles, once: your trade's partner Done, any other offer naming a player who moved Dead (a push when it is another team's trade); Reopen undoes it. A push comes when a team answers an offer whose player is also offered elsewhere. Nothing is sent from here.</p>
    </section>
  );
}

/** Every offer in League talk's 30 days: open ones first, answered ones after (Kyle, Nov 25 2026). */
export function OfferList({ offers, current, league }: { offers: TradeOffer[]; current?: string; league: string }) {
  const first = (o: TradeOffer) => o.versions[0]!;
  return (
    <section className="card stack-sm" aria-labelledby="offers-h">
      <h2 id="offers-h" className="eyebrow">Offers on Slack · {offers.filter((o) => !o.reply).length} open</h2>
      <ul className="plain stack-sm">
        {offers.slice(0, 12).map((o) => (
          <li key={o.id} style={{ overflowWrap: "anywhere" }}>
            <a href={offerPath(o, 0, league)}>{o.teamName}: {first(o).getNames.join(" + ")} for {first(o).giveNames.join(" + ")}{o.versions.length > 1 ? ` (${o.capped?.of ?? o.versions.length} versions)` : ""}</a>
            <span className="muted"> · {offerTime(o.at)}</span>
            {o.reply ? <span className="tag" style={{ marginLeft: 6 }}>You replied {offerTime((o.replies ?? [o.reply]).at(-1)!.at)}</span> : <span className="tag good" style={{ marginLeft: 6 }}>Open</span>}
            {o.id === current ? <span className="muted"> · shown above</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Every player in the trade with every season FODS shows, then every pick with its original team. */
export function Contracts({ contracts, picks, capTableAt }: { contracts: ContractFact[]; picks: Array<{ side: "give" | "get"; label: string; from?: string }>; capTableAt?: string }) {
  return (
    <div className="stack-sm">
      <h3 className="eyebrow" style={{ margin: 0 }}>Contracts</h3>
      <ul className="plain stack-sm">
        {contracts.map((c) => (
          <li key={c.side + c.id} className="stack-sm" style={{ gap: 4 }}>
            <div style={{ overflowWrap: "anywhere" }}><b>{c.side === "give" ? "I give" : "I get"}: {c.name}</b> <span className="muted" style={{ fontSize: 13 }}>{c.found ? `${SOURCE_LABEL[c.source!]}${c.source === "cap-table" && capTableAt ? `, read ${when(capTableAt)}` : ""}${c.unit && c.unit !== "active" ? ` · ${c.unit}` : ""}` : "no FODS contract by that name"}</span></div>
            {c.found ? (
              <div className="row" style={{ gap: 6 }}>
                {c.years.filter((y, k) => y.salary !== null || y.kind || c.years.slice(k + 1).some((x) => x.salary !== null)).map((y) => (
                  <span key={y.season} className={`chip${y.kind && y.kind !== "ufa-year" ? " warn" : ""}`}>{y.season} {y.salary !== null ? money(y.salary) : y.kind === "ufa-year" ? "" : "—"}{y.kind ? ` ${KIND_LABEL[y.kind] ?? y.kind}` : ""}</span>
                ))}
              </div>
            ) : null}
          </li>
        ))}
        {picks.map((p) => (
          <li key={p.side + p.label} style={{ overflowWrap: "anywhere" }}><b>{p.side === "give" ? "I give" : "I get"}: {p.label}</b> <span className="muted" style={{ fontSize: 13 }}>{p.from ? `originally ${p.from}${p.from.endsWith("s") ? "'" : "'s"}; ` : ""}a rookie-scale contract once drafted (CBA Pg. 11)</span></li>
        ))}
      </ul>
    </div>
  );
}

/** The trade's change to my books by season: in less out, the holds that would leave or arrive shown apart. */
export function Books({ books, competeSeason }: { books: BooksRow[]; competeSeason?: number }) {
  if (!books.length) return null;
  const compete = competeSeason ? `${competeSeason - 1}-${String(competeSeason % 100).padStart(2, "0")}` : undefined;
  const holds = books.flatMap((b) => b.holds.map((h) => ({ ...h, season: b.season })));
  return (
    <div className="stack-sm">
      <h3 className="eyebrow" style={{ margin: 0 }}>Your books by season</h3>
      <table>
        <thead><tr><th scope="col">Season</th><th scope="col" className="r">Out</th><th scope="col" className="r">In</th><th scope="col" className="r">Change</th></tr></thead>
        <tbody>{books.map((b) => (
          <tr key={b.season} className={b.season === compete ? "me" : undefined}>
            <td>{b.season}{b.season === compete ? " (compete)" : ""}</td>
            <td className="r">{b.out ? money(b.out) : "—"}</td>
            <td className="r">{b.in ? money(b.in) : "—"}</td>
            <td className="r">{b.known ? <b className={b.net > 0 ? "warn" : "good"}>{booksChange(b)}</b> : <Why note={b.unknown.map((u) => `${u.name}: ${u.why}`).join("; ")}><span className="muted">unknown</span></Why>}</td>
          </tr>
        ))}</tbody>
      </table>
      {holds.length ? <div className="muted" style={{ fontSize: 14 }}>Not counted, renounceable: {holds.map((h) => `${h.name}'s ${h.season} ${KIND_LABEL[h.kind] ?? h.kind} (${money(h.amount)}${h.side === "give" ? ", leaves with him" : ", arrives with him"})`).join("; ")}.</div> : null}
      {books.some((b) => !b.known) ? <div className="muted" style={{ fontSize: 14 }}>Unknown: {[...new Set(books.flatMap((b) => b.unknown.map((u) => `${u.name} (${u.why})`)))].join("; ")}.</div> : null}
      {books.some((b) => b.options.length) ? <div className="muted" style={{ fontSize: 14 }}>Counted, an option year: {[...new Set(books.flatMap((b) => b.options.map((o) => `${o.name}'s ${b.season} ${KIND_LABEL[o.kind]}`)))].join("; ")}.</div> : null}
    </div>
  );
}

/** The trade's lottery effect: both teams' finish and every 2027 first in play, before → after. */
export function LotteryEffect({ view, note }: { view?: TradeLotteryView; note?: string }) {
  if (!view) return note ? <div className="muted">{note}</div> : null;
  const wins = (x: number) => x.toFixed(1);
  const slot = (x: number | undefined) => (x === undefined ? "—" : x.toFixed(1));
  return (
    <div className="stack-sm">
      <h3 className="eyebrow" style={{ margin: 0 }}>Lottery effect</h3>
      <div className="scroll">
        <table>
          <thead><tr><th scope="col">Team</th><th scope="col" className="r">Wins</th><th scope="col" className="r">Playoffs</th><th scope="col" className="r">Play-in</th><th scope="col" className="r">3 balls</th><th scope="col" className="r">Bottom 3</th><th scope="col" className="r">#1 pick</th></tr></thead>
          <tbody>{view.teams.map((t) => (
            <tr key={t.teamId} className={t.me ? "me" : undefined}><td>{t.name}</td><td className="r">{moved(t.wins, wins)}</td><td className="r">{moved(t.playoffs)}</td><td className="r">{moved(t.playIn)}</td><td className="r">{moved(t.threeBalls)}</td><td className="r">{moved(t.bottomThree)}</td><td className="r">{moved(t.firstPick)}</td></tr>
          ))}</tbody>
        </table>
      </div>
      {view.picks.length ? (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">2027 first</th><th scope="col" className="r">In the lottery</th><th scope="col" className="r">#1</th><th scope="col" className="r">Average pick</th></tr></thead>
            <tbody>{view.picks.map((p) => (
              <tr key={p.label + p.side}><td>{p.label} · <span className={p.side === "you give" ? "warn" : p.side === "you get" ? "good" : "muted"}>{p.side}</span></td><td className="r">{moved(p.inLottery)}</td><td className="r">{moved(p.firstPick)}</td><td className="r">{p.avgSlot[0] === p.avgSlot[1] || slot(p.avgSlot[0]) === slot(p.avgSlot[1]) ? slot(p.avgSlot[0]) : `${slot(p.avgSlot[0])} → ${slot(p.avgSlot[1])}`}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      {note ? <div className="muted">{note} The 3 worst records get 2 balls, not 3 (CBA Pg. 10), so losing more does not always help a pick: compare the #1 chance, not the wins.</div> : null}
    </div>
  );
}

/**
 * The least salary to keep for the matching to pass (Kyle's build A, Dec 3 2026), each reading of provision
 * withheld-salary on its own line, with a link that grades the trade with it kept.
 */
export function LeastToKeep({ fits, myTeam, keepHref }: { fits: readonly WithholdFit[]; myTeam: string; keepHref: (who: "me" | "them", id: string, amount: number) => string }) {
  if (!fits.length) return null;
  const who = (team: string) => (team === myTeam ? "you" : team);
  return (
    <div className="stack-sm">
      <h3 className="eyebrow" style={{ margin: 0 }}>Least salary to keep</h3>
      <ul className="plain stack-sm">
        {fits.map((f) => {
          const how = WITHHOLD_READING_LABEL[f.reading];
          const mine = f.after?.find((x) => x.team === myTeam);
          const theirs = f.after?.find((x) => x.team !== myTeam);
          return (
            <li key={f.keeper + f.fits + f.reading} style={{ overflowWrap: "anywhere" }}>
              <b>Matching {how}:</b>{" "}
              {f.amount === undefined ? (
                <span className="bad">{f.why}</span>
              ) : f.amount === 0 ? (
                <span className="good">fits with nothing kept</span>
              ) : (
                <>
                  {f.fits === myTeam ? "Your side" : f.fits} fits if {who(f.keeper)} keep{f.keeper === myTeam ? "" : "s"} at least <b>{f.on!.map((o) => `${money(o.amount)} of ${o.name}`).join(" + ")}</b>
                  {theirs ? ` · ${theirs.team} ${money(theirs.payroll)} after (${CAP_BAND_LABEL[theirs.band]})` : ""}
                  {mine ? ` · you ${money(mine.payroll)} (${CAP_BAND_LABEL[mine.band]}), fee $${mine.fee.toFixed(2)}` : ""}
                  {f.verdict === "unclear" ? <span className="warn"> · still unclear on another open point</span> : null}
                  {f.on!.length === 1 ? <> · <a href={keepHref(f.keeper === myTeam ? "me" : "them", f.on![0]!.id, f.on![0]!.amount)}>Grade with it kept</a></> : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="muted" style={{ fontSize: 14 }}>The CBA lets a team keep up to half a player&apos;s salary this season (Pg. 5); the league&apos;s books leave it on the sender&apos;s payroll as dead money, the rest moves, later seasons go whole. Which figure the matching uses is not written (provision withheld-salary, ask Memphis), so both are shown: on the full salaries, keeping only moves the payrolls (and so the band each team is judged in); on the salaries that move, the kept part counts for neither side.</div>
    </div>
  );
}

const CALL_TEXT: Partial<Record<BoardCall, string>> = { keeper: "keeper", extend: "extend", develop: "develop", "sell-by-deadline": "sell by the deadline", "let-expire": "let expire", "sell-high": "sell high" };
const inMillions = (d: number) => `$${(d / 1e6).toFixed(1)}M`;

/**
 * Re-sign or walk (Kyle's build C, Dec 3 2026), one line per traded player whose deal ends inside the window: how he is
 * counted and why, the grade had he gone the other way, what a re-sign costs a season, and a link that switches him.
 */
export function ResignLines({ lines, href }: { lines: readonly ResignLine[]; href: (id: string, choice: ResignChoice) => string }) {
  return (
    <div className="stack-sm">
      <div className="eyebrow">Re-sign or walk</div>
      {lines.map((x) => {
        const why = x.source === "switch" ? "switched here" : x.source === "board" ? `the contracts board: ${CALL_TEXT[x.call!] ?? x.call}` : x.source === "incoming" ? "a player you get walks unless you switch him" : "not on the contracts board: counted re-signed";
        const cost = x.view.after.map((i) => `${x.seasons[i]} ${x.resignSalary[i] ? inMillions(x.resignSalary[i]!) : "no rate"}`).join(", ");
        const priced = x.resignPriced?.quote ? `${x.quote!.from}'s quote of ${x.quote!.date}${x.resignPriced.rate ? ", the league rate after it" : ""}` : "the league rate on his value";
        const other: ResignChoice = x.choice === "walk" ? "re-sign" : "walk";
        return (
          <div key={x.side + x.id} className="wrap-text">
            {x.side === "give" ? "I give" : "I get"}: <b>{x.name}</b>, deal through {x.through}. Counted as he <b>{x.choice === "walk" ? "walks" : "re-signs"}</b> after it ({why}): {signed(x.perGame, 2)} a game for me.
            {x.otherPerGame !== undefined ? <> If he {other === "walk" ? "walks" : "re-signs"} instead: {signed(x.otherPerGame, 2)}.</> : null}
            {" "}<span className="muted">A re-sign costs {cost} ({priced}).</span>{" "}
            <a href={href(x.id, other)}>Count him as he {other === "walk" ? "walks" : "re-signs"}</a>
          </div>
        );
      })}
      <div className="muted" style={{ fontSize: 13 }}>Past his deal a player counts for you only if he re-signs (your Dec 3 choices): yours by the contracts board&apos;s call, a player you get walks; a re-sign costs an agent&apos;s quote when one is on record (tell a chat), else the league&apos;s going rate on his value. A * in the table marks a season as counted. Their side counts every player as before.</div>
    </div>
  );
}

/** Each side whose verdict rests on its own mid-level, not read (another team's: "Legal if MLE unused"), and how much. */
export function mleConditions(check: TradeCheck): Array<{ team: string; amount: number }> {
  return check.sides.flatMap((s) => (s.exception?.kind === "mle" && !s.exception.known && s.verdict !== "illegal" ? [{ team: s.team, amount: s.exception.amount }] : []));
}

/** The order findings show in under the salary verdict: the exception a side leans on first, the reversal note last. */
export function findingOrder(f: CapFinding): number {
  return f.about === "exception" ? 0 : f.about === "reversal" ? 2 : 1;
}

function TradeResult({ result, keepHref, resignHref, theirName, timelineOf, books, redTeam, picks, capTableAt, competeSeason, lottery, lotteryNote }: { result: ReturnType<typeof gradeHawksTrade>; keepHref: (who: "me" | "them", id: string, amount: number) => string; resignHref: (id: string, choice: ResignChoice) => string; theirName: string; timelineOf: (fromTeamId: string | undefined, from: string) => string; books: BooksRow[]; redTeam: string[]; picks: Array<{ side: "give" | "get"; label: string; from?: string }>; capTableAt?: string; competeSeason?: number; lottery?: TradeLotteryView; lotteryNote?: string }) {
  const { grade, check, dynasty } = result;
  // Every season FODS lists: one a traded salary is unknown for keeps its "before" columns, its "after" ones unknown.
  const feeRows = feeTableRows(result);
  return (
    <div className="card stack-sm" style={{ borderColor: "var(--ink)" }}>
      {dynasty ? (
        <>
          <div style={{ fontSize: 18 }}><b className={verdictTone(dynasty.verdict)}>{dynasty.verdict.toUpperCase()}</b> · {dynasty.reasons[0]}</div>
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Season</th><th scope="col" className="r">Weight</th><th scope="col" className="r">Me</th><th scope="col" className="r">{theirName}</th></tr></thead>
              <tbody>{dynasty.seasons.map((s, i) => (
                <tr key={s}><td>{seasonLabel(s)}{i === 0 ? " (rest of season)" : ""}</td><td className="r">{dynasty.weights[i]!.toFixed(2)}</td><td className="r">{signed(dynasty.my.bySeason[i]!.delta, 0)}</td><td className="r">{signed(dynasty.their.bySeason[i]!.delta, 0)}</td></tr>
              ))}
              <tr className="me"><td>Per game, weighted</td><td /><td className="r">{signed(dynasty.my.perGame, 2)}</td><td className="r">{signed(dynasty.their.perGame, 2)}</td></tr></tbody>
            </table>
          </div>
          {result.dynastyToday ? <div className="num muted">By today&apos;s weights (each season × {result.dynastyToday.weights[1]!.toFixed(2)} of the one before): <span className={verdictTone(result.dynastyToday.verdict)}>{result.dynastyToday.verdict}</span> · {signed(result.dynastyToday.my.perGame, 2)} a game for me, {signed(result.dynastyToday.their.perGame, 2)} for {theirName}</div> : null}
          {dynasty.reasons.slice(2).map((r, k) => <div key={k} className={/likely understated|unknown|undrafted/.test(r) ? "warn" : "muted"}>{r}</div>)}
          {result.resign?.length ? <ResignLines lines={result.resign} href={resignHref} /> : null}
          <div className="scroll">
            <table>
              <thead><tr><th scope="col">Player</th><th scope="col" className="r">{seasonLabel(dynasty.seasons[0]!)}</th>{dynasty.seasons.slice(1).map((s) => <th key={s} scope="col" className="r">{seasonLabel(s)}</th>)}<th scope="col">Basis</th><th scope="col">Contract</th></tr></thead>
              <tbody>{[...dynasty.give.map((a) => ({ a, side: "give" as const })), ...dynasty.get.map((a) => ({ a, side: "get" as const }))].map(({ a, side }) => {
                const c = result.contracts.find((x) => x.side === side && x.id === a.id);
                return (
                  <tr key={side + a.id}>
                    <td>{side === "give" ? "I give" : "I get"}: {a.name}</td>
                    {(a.mine ?? a.values).map((v, i) => <td key={i} className="r">{a.mine && a.mine[i] !== a.values[i] ? <Why note={`${a.values[i]!.toFixed(0)} if he re-signed`}><span className="muted">{v.toFixed(0)}*</span></Why> : v.toFixed(0)}</td>)}
                    <td className="wrap-text muted">{a.note ?? (a.kind === "pick" ? `by its round; ${timelineOf(undefined, a.name.replace(/.*\(([^)]+)\).*/, "$1"))}` : "")}</td>
                    <td className="wrap-text">{a.kind === "pick" ? "rookie scale (CBA Pg. 11)" : c?.found ? `${c.salary != null ? money(c.salary) : "—"} this season${c.through ? `, through ${c.through}` : ""}${c.flags.length ? ` (${c.flags.join(", ")})` : ""}` : "not read"}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <div className="num muted">This season only: <span className={verdictTone(grade.verdict)}>{grade.verdict}</span> · me {grade.my.before.toFixed(0)} → {grade.my.after.toFixed(0)} ({signed(grade.my.delta)}; next 7 days {signed(grade.my.horizonDelta)}) · {theirName} {signed(grade.their.delta)}</div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 18 }}><b className={verdictTone(grade.verdict)}>{grade.verdict.toUpperCase()}</b> · {grade.reasons.join("; ")}</div>
          <div className="num">Me: {grade.my.before.toFixed(0)} → {grade.my.after.toFixed(0)} ({signed(grade.my.delta)}; next 7 days {signed(grade.my.horizonDelta)})</div>
          <div className="num">{theirName}: {grade.their.before.toFixed(0)} → {grade.their.after.toFixed(0)} ({signed(grade.their.delta)}; next 7 days {signed(grade.their.horizonDelta)})</div>
          {result.dynastyNote ? <div className="warn">This season only: {result.dynastyNote}</div> : null}
        </>
      )}
      <LotteryEffect {...(lottery ? { view: lottery } : {})} {...(lotteryNote ? { note: lotteryNote } : {})} />
      {feeRows.length ? (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">League fee</th><th scope="col" className="r">Payroll before</th><th scope="col" className="r">After</th><th scope="col" className="r">Fee before</th><th scope="col" className="r">After</th></tr></thead>
            <tbody>{feeRows.map((f) => (
              <tr key={f.season}>
                <td>{f.season}</td>
                <td className="r">{money(f.payrollBefore)}</td>
                <td className="r">{f.known ? money(f.payrollAfter) : <Why note="A traded salary is unknown for this season: see the note below."><span className="muted">unknown</span></Why>}</td>
                <td className="r">${f.feeBefore.toFixed(2)}</td>
                <td className="r">{f.known ? `$${f.feeAfter.toFixed(2)}` : <span className="muted">unknown</span>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}
      {result.feeNotes.map((n, k) => <div key={k} className="muted">{n}</div>)}
      {check ? (
        <>
          <div style={{ fontSize: 18 }}>
            Salaries: <b className={verdictTone(check.verdict)}>{check.verdict.toUpperCase()}</b>
            {/* A verdict that rests on another team's mid-level (not read: Kyle's "Legal if MLE unused") leads with that condition. */}
            {check.verdict !== "illegal" && mleConditions(check).length ? <b className="warn"> if {mleConditions(check).map((s) => `${s.team}'s mid-level has at least ${money(s.amount)} unused`).join(" and ")}: confirm with {mleConditions(check).map((s) => s.team).join(" and ")} before sending</b> : null}
          </div>
          {check.sides.map((s, i) => (
            <div key={s.team} className="num">
              {s.team}: {s.payrollBefore !== undefined ? `${money(s.payrollBefore)} → ${money(s.payrollAfter!)} (${CAP_BAND_LABEL[s.band!]})` : "payroll not known"}
              {i === 0 && s.feeBefore !== undefined && s.feeAfter !== undefined ? ` · fee $${s.feeBefore.toFixed(2)} → $${s.feeAfter.toFixed(2)}` : ""}
              {s.keeps ? ` · keeps ${money(s.keeps)}` : ""} ·{" "}
              {s.readings ? (
                <>
                  <span className={verdictTone(s.verdict)}>{s.verdict}</span>
                  {(["full", "reduced"] as const).map((rd) => <div key={rd} style={{ paddingLeft: 12 }}>matching {WITHHOLD_READING_LABEL[rd]}: <span className={verdictTone(s.readings![rd].verdict)}>{s.readings![rd].verdict}</span> · {s.readings![rd].rule}</div>)}
                </>
              ) : <span className={verdictTone(s.verdict)}>{s.rule}</span>}
              {s.cite ? <span className="muted"> ({s.cite})</span> : null}
            </div>
          ))}
          {/* The exception a side leans on first, then the rest in the check's order; the 48-hour note last. */}
          {[...check.findings].filter((f) => f.about !== "withholding" && (!f.team || !check.sides.some((s) => s.team === f.team && f.text.endsWith(s.rule)))).sort((x, y) => findingOrder(x) - findingOrder(y)).map((f, k) => (
            <div key={k} className={f.level === "illegal" ? "bad" : f.level === "note" && f.about !== "exception" ? "muted" : "warn"}>{f.text}{f.cite ? <span className="muted"> ({f.cite})</span> : null}</div>
          ))}
        </>
      ) : null}
      {check?.withholding ? <LeastToKeep fits={check.withholding} myTeam={check.sides[0].team} keepHref={keepHref} /> : null}
      {result.salaryNotes.map((n, k) => <div key={k} className="muted">{n}</div>)}
      <Contracts contracts={result.contracts} picks={picks} {...(capTableAt ? { capTableAt } : {})} />
      <Books books={books} {...(competeSeason ? { competeSeason } : {})} />
      {redTeam.length ? (
        <div className="stack-sm">
          <h3 className="eyebrow" style={{ margin: 0 }}>Red Team: the case against</h3>
          <ul className="stack-sm" style={{ margin: 0, paddingLeft: 20 }}>{redTeam.map((r, k) => <li key={k} style={{ overflowWrap: "anywhere" }}>{r}</li>)}</ul>
        </div>
      ) : null}
    </div>
  );
}
