import { freshness } from "@/lib/data";

/** The "data as of / executor online" strip: on Home for every league, on a league's pages for that league. */
export async function Strip({ leagueId }: { leagueId?: string }) {
  const chips = await freshness(leagueId);
  if (!chips.length) return null;
  // What an amber or red chip means and what to do about it, in words on the page (audit U-02: it was a hover title).
  const notes = chips.filter((c) => c.title && (c.tone === "warn" || c.tone === "bad"));
  return (
    <>
    <ul className="strip chips" aria-label="Data freshness and executors">
      {chips.map((c) => (
        <li key={c.key}>
          <span className="pill">
            <span className={`dot ${c.tone === "none" ? "" : c.tone}`} aria-hidden="true" />
            {c.text}
            {c.title ? <span className="sr-only">. {c.title}</span> : null}
          </span>
        </li>
      ))}
    </ul>
    {notes.length > 0 && (
      <ul className="strip-notes" aria-hidden="true">
        {notes.map((c) => <li key={c.key} className={c.tone}>{c.title}</li>)}
      </ul>
    )}
    </>
  );
}
