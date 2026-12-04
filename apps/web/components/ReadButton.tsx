import type { ReadRequest } from "@fa/db";
import { ago } from "@/lib/format";
import { actUrl } from "@/lib/act";

/** A "read it now" button for the Hawks (a team from Fantrax, the salaries from FODS, the whole league again) and how the last read went. */
export function ReadButton({ kind, target, label, back, last, cta }: { kind: "fantrax-team" | "fods-cap" | "league-refresh"; target?: string; label: string; back: string; last?: ReadRequest; cta: string }) {
  const busy = last && (last.status === "pending" || last.status === "running");
  return (
    <form action={actUrl("requestHawksRead")} method="post" className="row" style={{ gap: 10 }}>
      <input type="hidden" name="kind" value={kind} />
      {target ? <input type="hidden" name="target" value={target} /> : null}
      <input type="hidden" name="label" value={label} />
      <input type="hidden" name="back" value={back} />
      <button className="btn" type="submit" disabled={busy}>{busy ? "Reading…" : cta}</button>
      {last ? (
        <span className={`muted${last.status === "failed" ? " bad" : ""}`} style={{ fontSize: 14 }}>
          {last.status === "done" ? `Last read ${ago(last.finishedAt)}` : last.status === "failed" ? `Last read failed ${ago(last.finishedAt)}: ${last.note}` : `Asked ${ago(last.requestedAt)}${last.status === "running" ? ", reading now" : ", waiting to start"}`}
        </span>
      ) : null}
    </form>
  );
}
