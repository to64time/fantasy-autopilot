import baseballRuleset from "../../../leagues/baseball/ruleset.v1.json" with { type: "json" };
import baseballLineups from "../../../leagues/baseball/lineups.json" with { type: "json" };
import { gwinnettLineupWords } from "@/lib/autopilot-limits";
import { latestSnapshot } from "@/lib/data";
import { when } from "@/lib/format";

/**
 * Gwinnett's day lineup on the site (Kyle, Dec 11 2026, his card "Lineups auto, pickups on Approve";
 * docs/BASEBALL-LINEUPS.md): the newest lineup run's plan (`gwinnett-lineup` snapshot), what it saved and why each
 * player starts or sits. Structural types: the site loads no planner code.
 */
interface Snap {
  date: string;
  readAt: string;
  kind: "morning" | "follow-up";
  outcome: "saved" | "unchanged" | "waiting" | "failed" | "not-run";
  note: string;
  page: { rows: Array<{ id: string; name: string; slot: string; mlbTeam?: string; minors: boolean; il: boolean; locked: boolean }> };
  plan: {
    lineup: Array<{ id: string; slot: string }>;
    changes: Array<{ id: string; name: string; from: string; to: string }>;
    total: number;
    current: number;
    players: Array<{ id: string; name: string; value: number; why: string; fallback?: boolean }>;
    notes: string[];
  };
}

const ORDER = ["C", "1B", "2B", "3B", "SS", "OF", "UT", "SP", "RP", "BENCH"];
const OUTCOME: Record<Snap["outcome"], string> = {
  saved: "Saved on FODS and confirmed from its re-read",
  unchanged: "FODS already had the best lineup",
  waiting: "Waiting on your Approve",
  failed: "Not saved",
  "not-run": "Not saved (the autopilot held it)",
};

export async function GwinnettLineup({ leagueId }: { leagueId: string }) {
  const snap = await latestSnapshot<Snap>(leagueId, "gwinnett-lineup");
  const s = snap?.payload;
  if (!s) {
    return (
      <section className="card stack-sm">
        <h2 className="eyebrow">Lineup</h2>
        <p>No lineup run yet. The first is on MLB&apos;s opening day (Mar 24, 2027) at 8:30 AM PT; after that each game day, plus a run 40 minutes before the later slates. {gwinnettLineupWords(baseballRuleset, baseballLineups).firstRun}</p>
      </section>
    );
  }
  const by = new Map(s.plan.players.map((p) => [p.id, p]));
  const row = new Map(s.page.rows.map((r) => [r.id, r]));
  const from = new Map(s.plan.changes.map((c) => [c.id, c.from]));
  const lineup = [...s.plan.lineup].sort((a, b) => ORDER.indexOf(a.slot) - ORDER.indexOf(b.slot) || (by.get(b.id)?.value ?? 0) - (by.get(a.id)?.value ?? 0));
  const reserve = s.page.rows.filter((r) => r.minors || r.il);
  return (
    <>
      <section className="stack-sm" aria-labelledby="gw-lineup">
        <h2 id="gw-lineup" className="sec-h">Lineup · {s.date}</h2>
        <p className="notes">
          {OUTCOME[s.outcome]}: {s.note}. {s.kind === "morning" ? "Morning run" : "Later run"}, {when(snap!.fetchedAt)}. Projected {s.plan.total} pts (FODS points; the lineup as it stood: {s.plan.current}).
        </p>
        <ul className="prows">
          {lineup.map((a) => {
            const p = by.get(a.id);
            const r = row.get(a.id);
            const moved = from.get(a.id);
            const sub = [r?.mlbTeam, p?.why, r?.locked ? "locked" : undefined, p?.fallback ? "no projection" : undefined].filter(Boolean).join(" · ");
            return (
              <li key={a.id} className={`prow ${a.slot === "BENCH" ? "dim" : ""}`}>
                <span className="slot">{a.slot === "BENCH" ? "BN" : a.slot}</span>
                <span className="who"><b>{p?.name ?? r?.name ?? a.id}</b><span>{sub}{moved ? <span className="warn"> · from {moved === "BENCH" ? "BN" : moved}</span> : null}</span></span>
                <span className="proj">{(p?.value ?? 0).toFixed(1)}</span>
              </li>
            );
          })}
        </ul>
        {s.plan.notes.length ? <ul className="notes">{s.plan.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        {reserve.length ? <p className="notes">Not in the lineup: {reserve.map((r) => `${r.name} (${r.il ? "IL" : "minors"})`).join(", ")}.</p> : null}
      </section>
      <p className="notes">How a player&apos;s day is valued: a hitter&apos;s points per start when his club&apos;s batting order has him (before it is posted, his share of starts); a starter only when MLB lists him as today&apos;s probable; a reliever his share of games. Pickups, call-ups and IL moves wait for your Approve on the To-do.</p>
    </>
  );
}
