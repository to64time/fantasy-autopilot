import type { ReactNode } from "react";

/**
 * The redesign's broadcast pieces (Kyle, Nov 21 2026; docs/REDESIGN.md), shared by the team pages and the league
 * pages: the scorebug (two rows, a team-colored block each, the score, a footer) and the "more" links under a section.
 */
export interface ScorebugSide {
  abbr: string;
  name: string;
  score: string;
  color: string;
}

export function Scorebug({ me, them, foot }: { me: ScorebugSide; them: ScorebugSide; foot: [ReactNode, ReactNode] }) {
  return (
    <div className="scorebug">
      <div className="sb-row"><span className="sb-abbr" style={{ background: me.color }}>{me.abbr}</span><span className="sb-name">{me.name}</span><span className="sb-score">{me.score}</span></div>
      <div className="sb-row"><span className="sb-abbr" style={{ background: them.color }}>{them.abbr}</span><span className="sb-name">{them.name}</span><span className="sb-score muted">{them.score}</span></div>
      <div className="sb-foot"><span className="good">{foot[0]}</span><span>{foot[1]}</span></div>
    </div>
  );
}

export function More({ links }: { links: Array<[string, string]> }) {
  return <div className="more">{links.map(([href, label]) => <a key={href} href={href}>{label} →</a>)}</div>;
}
