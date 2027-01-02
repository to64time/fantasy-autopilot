# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

## Covers for the current season only (Find Gwinnett's next trades) — Fri Jan 1, 2027, about 4:45-5:15 PM PST: the branch `claude/project-thread-t93sre`, from main 1121c20
- Kyle (Jan 1, 4:40 PM PST, project chat): Justin answered his questions. Q9, the commissioner in a Slack DM to Kyle,
  Dec 29 2026: covered salary counts for the current season only; future years can't be covered. The trade finder had
  held a cover for every year of the contract.
- `mlb/src/fa_mlb/trades.py`: `Realism.cover_seasons` from `offseason-2027.json` `trades.rules.coverSeasons` (1, with
  its source; replaces `coverOpenQuestion`); `Side.gain`, `surplus_view`, `receive_view` and `neutral_balance` hold the
  cover only for seasons before it. Test: a two-year contract half covered costs its receiver half in 2027 and all in
  2028, on both sides and in the neutral balance.
- The desk's trade block of Jan 1 (snapshot `baseball-desk-read`, read 8:42 AM PST) recorded as
  `fixtures/baseball/fods/trade-block-aaa-2027-01-01.json` (39 players, 14 teams; checked against the snapshot).
- Reruns (Dec 10 rosters, values v5): the sheet (asOf 2027-01-02, pitchable to Jan 23) has seven gets, was four,
  Reynolds first. The same seven come out under the old rule: the covered gets send Musgrove or Lukes, whose contracts
  end after 2027. The answer removes five covered salary moves (Cole, Webb) and Peterson's from the plan's package.
- The ledger (read only): no Gwinnett pitch is waiting or sent. Two expired, untapped pitches carried a cover: Peterson
  at 50% + Mazur to Columbus (Dec 23, Dec 30), which Columbus would now read at -$19.7M, and Roupp + Musgrove at 50% to
  Lehigh Valley (Dec 27), unchanged.
- Docs: `BASEBALL-TRADES.md` (the rule, the rerun), `BASEBALL-TRADE-AGENT.md`, `ARCHITECTURE.md`, `HANDOFF.md`.
