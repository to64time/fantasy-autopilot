import policyFile from "../../../../leagues/autopilot.json" with { type: "json" };
import frontOfficeFile from "../../../../leagues/hawks/front-office.json" with { type: "json" };
import calendarFile from "../../../../leagues/hawks/calendar.json" with { type: "json" };
import baseballRuleset from "../../../../leagues/baseball/ruleset.v1.json" with { type: "json" };
import baseballLineups from "../../../../leagues/baseball/lineups.json" with { type: "json" };
import { GM_RECORD_KIND, type GmSessionRecord, parseHawksCalendar, pacificDay, upcomingDeadlines, whenText } from "@fa/planner";
import { MOVE_KINDS, type MoveKind, NOT_ENFORCED, TIER_SET_ELSEWHERE, type Tier, loadPolicy, tierOf, tierSetElsewhere } from "@fa/autopilot";
import { globalStop, recentDecisions } from "@fa/db";
import { Flash } from "@/components/Flash";
import { StopSwitch } from "@/components/StopSwitch";
import { GmDesk } from "@/components/GmDesk";
import { allLeagues, snapshotsOf } from "@/lib/data";
import { gLeagueLimitsLine, gwinnettLineupWords, notEnforcedLines } from "@/lib/autopilot-limits";
import { db } from "@/lib/db";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<MoveKind, string> = {
  set_lineup: "Lineup",
  late_swap: "Late-scratch swap",
  add_drop: "Add / drop",
  stream_kdef: "K / DEF stream",
  read_refresh: "Refresh after a league trade",
  gleague_bid: "G-League bid",
  two_way_convert: "Two-way conversion",
  gleague_drop: "G-League drop (waive to his agent)",
  offer_decline: "Decline a losing offer",
  trade_pitch: "Send a trade pitch",
  trade_counter: "Send a counter",
  trade_accept: "Accept a trade",
  dm_reply: "Reply to a DM (the GM session)",
  extension: "Extension",
  renounce: "Renounce a hold",
  fa_offer: "Free-agent offer",
  dpe_use: "Use the DPE",
  fee_payment: "Pay a league fee",
  league_post: "Post on WordPress / Slack channels",
  commish_question: "Ask the commissioner (DM)",
  call_up: "Call-up",
  commissioner_control: "Commissioner controls",
  offseason_bid: "Offseason free-agent bids",
  tender: "Tender decisions",
  restructure: "Contract restructures",
  fa_bid: "Free-agent bids",
  waiver_claim: "Waiver claims",
  roster_move: "Roster moves",
};
const TIER_LABEL: Record<Tier, string> = { shadow: "Shadow (logs only)", auto: "Auto", veto: "Auto + veto", approve: "Approve", kyle: "You do it", never: "Never" };
const TIER_TONE: Partial<Record<Tier, string>> = { auto: "good", veto: "good", never: "bad" };

/** The autopilot (Phase 0, Dec 6 2026): the Stop switch, what each league's autopilot may do, and every decision. */
export default async function Autopilot({ searchParams }: { searchParams: Promise<{ flash?: string; tone?: string }> }) {
  const policy = loadPolicy(policyFile);
  const [stop, decisions, leagues, gm] = await Promise.all([globalStop(db()), recentDecisions(db(), { limit: 100 }), allLeagues(), snapshotsOf<GmSessionRecord>("hawks", GM_RECORD_KIND, 7)]);
  const names = new Map(leagues.map((l) => [l.id, l.name]));
  const ids = Object.keys(policy.leagues);
  const now = new Date();
  const deadlines = upcomingDeadlines(parseHawksCalendar(calendarFile), pacificDay(now), 45);
  const newestPitch = decisions.find((d) => d.kind === "trade_pitch")?.createdAt;
  const pitches = newestPitch ? decisions.filter((d) => d.kind === "trade_pitch" && newestPitch.getTime() - d.createdAt.getTime() < 3_600_000) : [];
  return (
    <main className="wrap stack">
      <h1 className="disp" style={{ fontSize: 34 }}>Autopilot</h1>
      <Flash sp={await searchParams} />
      <StopSwitch stop={stop} back="/autopilot" />
      <section className="card stack-sm" aria-labelledby="deadline">
        <h2 id="deadline" className="eyebrow">Hawks deadline run</h2>
        <ul className="plain">{deadlines.map((d) => <li key={d.id}><b>{whenText(d)}</b>: {d.title}</li>)}</ul>
        <h3 className="eyebrow">Tonight's pitches</h3>
        {pitches.length === 0 ? <p className="empty">None yet: the trade agent picks up to 3 after the nightly league sweep.</p> : (
          <ul className="plain">{pitches.map((p) => { const f = p.facts as { message?: string; mePerGame?: number } | null; return <li key={p.id}><b>{p.subject.replace(/^Pitch /, "")}</b> ({p.outcome === "log" ? "would pitch, shadow" : p.outcome}{f?.mePerGame !== undefined ? `, ${f.mePerGame >= 0 ? "+" : ""}${f.mePerGame.toFixed(2)}/g` : ""}){f?.message ? <><br /><span className="muted">"{f.message}"</span></> : null}</li>; })}</ul>
        )}
      </section>
      <GmDesk records={gm} now={now} />
      <section className="card tight" aria-labelledby="tiers">
        <h2 id="tiers" className="eyebrow" style={{ margin: "0 8px 8px" }}>What it may do</h2>
        <div className="scroll">
          <table style={{ fontSize: 14 }}>
            <thead><tr><th scope="col">Move</th>{ids.map((id) => <th key={id} scope="col">{names.get(id) ?? id}</th>)}</tr></thead>
            <tbody>
              {MOVE_KINDS.filter((k) => ids.some((id) => policy.leagues[id]!.tiers[k])).map((k) => (
                <tr key={k}>
                  <td>{KIND_LABEL[k]}</td>
                  {ids.map((id) => {
                    const t = tierOf(policy, id, k);
                    const listed = !!policy.leagues[id]!.tiers[k];
                    // A tier the ladder decides (audit H-04) says so on the tag and in its note, so the file never reads as the switch.
                    const elsewhere = listed ? tierSetElsewhere(id, k) : undefined;
                    // Gwinnett's lineups wait for Approve until the ruleset is accepted and a game-day page is captured
                    // (audit BUG-032): shown so, never as a green Auto that is not in force yet.
                    const held = listed && id === "gwinnett" && k === "set_lineup" ? gwinnettLineupWords(baseballRuleset, baseballLineups) : undefined;
                    const note = [held?.note, policy.leagues[id]!.tierNotes?.[k], elsewhere ? `Not the switch: ${elsewhere}.` : undefined].filter(Boolean).join(" ");
                    const tag = listed ? <span className={`tag${TIER_TONE[t] && !elsewhere && !held?.tier ? ` ${TIER_TONE[t]}` : ""}`}>{held?.tier ?? TIER_LABEL[t]}{elsewhere ? " (ladder)" : ""}</span> : <span className="muted">n/a</span>;
                    // The note behind a tier opens on a tap (audit U-02: it was a hover title a phone cannot reach).
                    return <td key={id}>{note ? <details className="why"><summary>{tag}</summary><p>{note}</p></details> : tag}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted" style={{ margin: "8px" }}>A move type moves up a tier only on your word (docs/DECISIONS.md). Limits: {gLeagueLimitsLine(policy.leagues.hawks?.limits, frontOfficeFile.gLeague)}; payroll stays under {policy.leagues.hawks?.limits.payrollCeiling}; never traded: {(policy.leagues.hawks?.limits.untouchable ?? []).join(", ")}.</p>
        {Object.entries(TIER_SET_ELSEWHERE).filter(([id]) => ids.includes(id)).map(([id, e]) => (
          <p key={`ladder-${id}`} className="muted" style={{ margin: "8px" }}>Marked (ladder): {e.why}.</p>
        ))}
        {notEnforcedLines(policy.leagues, NOT_ENFORCED).map((line) => (
          <p key={line} className="muted" style={{ margin: "8px" }}>In the file, checked by no code: {line}.</p>
        ))}
      </section>
      <section className="card tight" aria-labelledby="journal">
        <h2 id="journal" className="eyebrow" style={{ margin: "0 8px 8px" }}>Every decision</h2>
        {decisions.length === 0 ? <p className="empty" style={{ margin: 8 }}>No decisions yet.</p> : (
          <div className="scroll">
            <table style={{ fontSize: 14 }}>
              <thead><tr><th scope="col">When</th><th scope="col">League</th><th scope="col">Move</th><th scope="col">Verdict</th><th scope="col">Why</th><th scope="col">Result</th></tr></thead>
              <tbody>
                {decisions.map((d) => (
                  <tr key={d.id}>
                    <td>{when(d.createdAt, now)}</td>
                    <td>{d.leagueId ? (names.get(d.leagueId) ?? d.leagueId) : "all"}</td>
                    <td>{d.subject}</td>
                    <td>{d.outcome}{d.dueAt ? ` (${when(d.dueAt, now)})` : ""}</td>
                    <td>{d.reasons.slice(1).join("; ") || d.reasons[0]}</td>
                    <td>{d.result ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
