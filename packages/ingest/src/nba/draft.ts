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
    out.push({ draft, round: overall <= 30 ? 1 : 2, overall, name: r.athlete_display_name || r.athlete_full_name || "" });
  }
  return out;
}
