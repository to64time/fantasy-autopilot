import { freshness } from "@/lib/data";

/** The "data as of / executor online" strip: on Home for every league, on a league's pages for that league. */
export async function Strip({ leagueId }: { leagueId?: string }) {
  const chips = await freshness(leagueId);
  if (!chips.length) return null;
  return (
    <ul className="strip chips" aria-label="Data freshness and executors">
      {chips.map((c) => (
        <li key={c.key}>
          <span className="pill" title={c.title}>
            <span className={`dot ${c.tone === "none" ? "" : c.tone}`} aria-hidden="true" />
            {c.text}
            {c.title ? <span className="sr-only">. {c.title}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
