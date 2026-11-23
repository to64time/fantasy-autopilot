/**
 * sportsdataverse espn_nba_draft/draft_<year>.csv -> the NBA draft's picks (round, overall slot, name). The draft's
 * athlete ids are not the box scores' ids, so a pick is tied to a player by name (docs/NBA-DYNASTY.md → B).
 */
import type { Row } from "../csv";

export interface NbaDraftPick {
  /** The draft's year (June): its rookies play the season ending the next year. */
  draft: number;
  round: 1 | 2;
  /** 1-60. */
  overall: number;
  name: string;
}

export function parseNbaDraft(rows: Iterable<Row>): NbaDraftPick[] {
  const out: NbaDraftPick[] = [];
  for (const r of rows) {
    const overall = Number(r.overall_pick);
    const draft = Number(r.season);
    if (!(overall >= 1 && overall <= 60) || !draft) continue;
    // The real drafts' file (Wikipedia) carries the round: a forfeited pick makes a round short (2003: 29 firsts).
    const round = r.round === "1" || r.round === "2" ? (Number(r.round) as 1 | 2) : overall <= 30 ? 1 : 2;
    out.push({ draft, round, overall, name: r.athlete_display_name || r.athlete_full_name || "" });
  }
  return out;
}
