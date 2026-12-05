import { readFlash } from "@/lib/flash";
import { ScrollToHash } from "@/components/ScrollToHash";

/** The answer of the form that just redirected here, if any, and the section the address names, scrolled to. */
export function Flash({ sp }: { sp: { flash?: string | string[]; tone?: string | string[] } | undefined }) {
  const f = readFlash(sp);
  if (!f) return <ScrollToHash />;
  return (
    <>
      <ScrollToHash />
      <p className={`flash ${f.tone}`} role={f.tone === "bad" ? "alert" : "status"}>{f.text}</p>
    </>
  );
}
