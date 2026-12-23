import { actUrl } from "@/lib/act";
import { readFlash } from "@/lib/flash";
import { ScrollToHash } from "@/components/ScrollToHash";

/** A move's id as the ledger writes it (a UUID): anything else in the address is no Undo. */
const MOVE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The answer of the form that just redirected here, if any, and the section the address names, scrolled to. A Done's
 * answer carries an Undo for that move (audit U-08; Kyle's card Dec 22 2026, "Undo for 24 hours"): it posts to
 * `undoDoneMove`, which checks the Done is his and recent, and lands on the to-do with the card back.
 */
export function Flash({ sp }: { sp: { flash?: string | string[]; tone?: string | string[]; undo?: string | string[] } | undefined }) {
  const f = readFlash(sp);
  if (!f) return <ScrollToHash />;
  const undo = Array.isArray(sp?.undo) ? sp.undo[0] : sp?.undo;
  const role = f.tone === "bad" ? "alert" : "status";
  if (f.tone !== "good" || !undo || !MOVE_ID.test(undo)) {
    return (
      <>
        <ScrollToHash />
        <p className={`flash ${f.tone}`} role={role}>{f.text}</p>
      </>
    );
  }
  return (
    <>
      <ScrollToHash />
      <div className={`flash ${f.tone} row`} role={role} style={{ margin: "1em 0", justifyContent: "space-between" }}>
        <span>{f.text}</span>
        <form action={actUrl("undoDoneMove")} method="post">
          <input type="hidden" name="id" value={undo} />
          <button type="submit" className="btn">Undo</button>
        </form>
      </div>
    </>
  );
}
