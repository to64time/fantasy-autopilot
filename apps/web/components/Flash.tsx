import { readFlash } from "@/lib/flash";

/** The answer of the form that just redirected here, if any. */
export function Flash({ sp }: { sp: { flash?: string | string[]; tone?: string | string[] } | undefined }) {
  const f = readFlash(sp);
  if (!f) return null;
  return <p className={`flash ${f.tone}`} role={f.tone === "bad" ? "alert" : "status"}>{f.text}</p>;
}
