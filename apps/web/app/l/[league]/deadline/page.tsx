import type { DeadlineBoard, DeadlineBoardTarget, DeadlineTargetState } from "@fa/planner/nba-deadline";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { when } from "@/lib/format";

export const dynamic = "force-dynamic";

type DeadlineSnapshot = DeadlineBoard & { generatedAt: string; salaries: string };

const STATE_LABEL: Record<DeadlineTargetState, string> = { due: "tonight", later: "later", pitched: "pitched", busy: "in talks", dead: "dead", blocked: "blocked", stale: "gone", queued: "queued" };
const STATE_TONE: Record<DeadlineTargetState, string> = { due: "good", later: "", pitched: "", busy: "warn", dead: "bad", blocked: "bad", stale: "bad", queued: "" };
const STATUS_LABEL: Record<string, string> = { sold: "Sold", "in-talks": "In talks", open: "Pitch tonight", waiting: "Waiting", "out-of-targets": "Out of targets", "not-yet": "Not yet", closed: "Closed" };
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const deal = (t: Pick<DeadlineBoardTarget, "give" | "get" | "keep">) => `${t.give.join(" + ")} for ${t.get.join(" + ")}${t.keep ? `, keeping $${(t.keep.amount / 1e6).toFixed(1)}M of ${t.keep.name}'s salary` : ""}`;

/**
 * The sell plan to the Jan 15 trade deadline (Kyle, Dec 6 2026: "a week-by-week sell plan for Kuzma, Achiuwa, Grant
 * Williams and the rest, with targets for each"; docs/DEADLINE-PLAN.md): the nightly `hawks-deadline` board. A target
 * due tonight becomes a trade pitch on the to-do, sent only after Kyle's Approve. Nothing on this page is a move.
 */
export default async function Deadline({ params }: { params: Promise<{ league: string }> }) {
  const { league } = await params;
  const l = await leagueOr404(league);
  if (l.sport !== "nba") return <p className="empty">This league has no deadline plan.</p>;
  const snap = await latestSnapshot<DeadlineSnapshot>(l.id, "hawks-deadline");
  if (!snap) return <p className="empty">No deadline board yet. It is built each night with the league sweep (about 10:40 PM PT), from leagues/hawks/deadline-plan.json.</p>;
  const b = snap.payload;
  const sold = b.players.filter((p) => p.status === "sold").length;
  return (
    <>
      <section className="card stack-sm" aria-labelledby="dl">
        <h2 id="dl" className="eyebrow">Trade deadline · {day(b.deadline)}</h2>
        <div className="tiles">
          <div className="tile"><div className="lbl">DAYS LEFT</div><div className="val">{Math.max(0, b.daysLeft)}</div><div className="txt">to Jan 15</div></div>
          <div className="tile"><div className="lbl">SOLD</div><div className="val">{sold} of {b.players.length}</div><div className="txt">on the sell list</div></div>
          <div className="tile"><div className="lbl">PRICE</div><div className="val">{b.phase.label}</div><div className="txt">{b.due.length} pitch{b.due.length === 1 ? "" : "es"} tonight</div></div>
        </div>
        {b.week ? (
          <div>
            <p><b>{b.week.label}</b> ({day(b.week.from)} to {day(b.week.to)})</p>
            <ul>{b.week.focus.map((f) => <li key={f}>{f}</li>)}</ul>
          </div>
        ) : null}
        <p className="notes">{b.phase.text}</p>
        {b.notes.map((n) => <p key={n} className="notes"><b>{n}</b></p>)}
      </section>

      <section className="card tight" aria-labelledby="dl-players">
        <h2 id="dl-players" className="eyebrow" style={{ margin: "0 8px 8px" }}>The sell list</h2>
        {b.players.map((p) => (
          <details key={p.name} open={p.status === "open"} style={{ margin: "0 8px 8px" }}>
            <summary><b>{p.name}</b> <span className={`tag ${p.status === "sold" ? "good" : p.status === "open" ? "warn" : ""}`}>{STATUS_LABEL[p.status] ?? p.status}</span> <span className="muted">{p.line.replace(`${p.name}: `, "")}</span></summary>
            <p className="notes">{p.goal}</p>
            <div className="scroll">
              <table>
                <thead><tr><th scope="col">Team</th><th scope="col">Deal ({b.phase.label.toLowerCase()})</th><th scope="col">Opens</th><th scope="col">State</th><th scope="col">Why</th></tr></thead>
                <tbody>{p.targets.map((t) => (
                  <tr key={t.key}>
                    <td>{t.team}</td>
                    <td>{deal(t)}{t.check?.note ? <div className="muted" style={{ fontSize: 13 }}>{t.check.note}</div> : null}</td>
                    <td className="nw">{day(t.from)}</td>
                    <td><span className={`tag ${STATE_TONE[t.state]}`}>{STATE_LABEL[t.state]}</span>{t.pitchedAt ? <span className="muted"> {day(t.pitchedAt)}</span> : null}{t.reason ? <div className="muted" style={{ fontSize: 13 }}>{t.reason}</div> : null}</td>
                    <td>{t.why}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        ))}
        <p className="notes" style={{ margin: "8px 8px 0" }}>Held: {b.hold.map((h) => `${h.name} (${h.why})`).join("; ")}</p>
      </section>

      <p className="notes">Built {when(new Date(b.generatedAt))}; salaries: {b.salaries}. A target due tonight goes to the to-do as a trade pitch (one tap each, sent from your Slack as a one-line DM). The plan lives in leagues/hawks/deadline-plan.json; tell a chat to change a target.</p>
    </>
  );
}
