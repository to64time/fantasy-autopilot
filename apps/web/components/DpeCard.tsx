import type { DpeRecord } from "@fa/db";
import { money } from "@fa/rules";
import { actUrl } from "@/lib/act";

const STATUS: Record<DpeRecord["status"], { text: string; tone: string }> = {
  flagged: { text: "Flagged: not applied for", tone: "warn" },
  approved: { text: "Approved: the trade checks use it", tone: "good" },
  used: { text: "Used", tone: "" },
};
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const day = (iso: string) => DAY.format(new Date(`${iso}T00:00:00Z`));

/**
 * The Disabled Player Exception on the Cap tab (Kyle, Dec 5 2026: "Flag + use once approved"; CBA Pg. 10): each of his
 * players flagged out for the season this season, the DPE he would bring, a draft of the application for Kyle to send
 * Memphis himself, and the Approved / Used / Clear buttons. Nothing here applies for or posts anything.
 */
export function DpeCard({ records, league, today }: { records: readonly DpeRecord[]; league: string; today: string }) {
  if (!records.length) return null;
  return (
    <section id="dpe" className="card stack-sm" aria-labelledby="dpe-h">
      <h2 id="dpe-h" className="eyebrow">Disabled Player Exception · {records.length}</h2>
      {records.map((r) => {
        const lapsed = r.until !== undefined && today > r.until;
        const tone = lapsed ? { text: "Expired at the trade deadline", tone: "" } : STATUS[r.status];
        const worth = r.amount !== undefined ? money(r.amount) : "half his salary";
        return (
          <div key={`${r.player}-${r.season}`} className="stack-sm">
            <div className="row" style={{ alignItems: "baseline", gap: 8 }}>
              <b>{r.player}</b>
              <span className={`tag ${tone.tone}`}>{tone.text}</span>
              <span className="num">{worth}</span>
            </div>
            <div className="muted">{r.why ? `${r.why}. ` : ""}{r.until ? `Expires at the trade deadline, ${day(r.until)}.` : ""}</div>
            {r.status === "flagged" && !lapsed ? (
              <details>
                <summary className="muted">Application to Memphis (you send it)</summary>
                <p style={{ margin: "4px 0", padding: 8, background: "var(--chip)", borderRadius: 8 }}>
                  I&apos;d like to apply for a Disabled Player Exception for {r.player}{r.why ? ` (${r.why})` : ""}. By the CBA (Pg. 10) it would be worth {worth}, half his salary this season.
                </p>
              </details>
            ) : null}
            {!lapsed ? (
              <form action={actUrl("saveDpe")} method="post" className="row" style={{ gap: 6 }}>
                <input type="hidden" name="league" value={league} />
                <input type="hidden" name="player" value={r.player} />
                <input type="hidden" name="season" value={r.season} />
                {r.status !== "approved" && r.status !== "used" ? <button type="submit" name="status" value="approved" className="btn" aria-label={`Memphis approved ${r.player}'s DPE`}>Approved by Memphis</button> : null}
                {r.status === "approved" ? <button type="submit" name="status" value="used" className="btn" aria-label={`${r.player}'s DPE is used`}>Used</button> : null}
                <button type="submit" name="status" value="clear" className="btn" aria-label={`Clear ${r.player}'s DPE line`}>Clear</button>
              </form>
            ) : null}
          </div>
        );
      })}
      <p className="notes">The DPE is worth half the injured player&apos;s salary and covers one player: a trade for one expiring contract below it, or a 1-year signing below it, never combined with another tool. It needs the commissioner&apos;s approval and expires at the trade deadline (CBA Pg. 10). Flagged by the daily run from ESPN&apos;s injury report: out for the season, or back after the regular season. Once you press Approved, the trade checker, the ideas and the buyer screen use it until the deadline or until you press Used.</p>
    </section>
  );
}
