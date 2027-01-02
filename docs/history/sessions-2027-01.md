# Session log — January 2027

Add-only history of the work sessions, newest first. Never required reading: the current state is in
`docs/HANDOFF.md` (one page), Kyle's decisions in `docs/DECISIONS.md`. Add each session's entry at the top; leave older
entries as they were written.

---

## Reprice the QO players (Plan Gwinnett's free-agent bids) — Fri Jan 1, 2027, about 4:50-6:05 PM PST: the branch `claude/project-thread-fw7vcs`, from main 1121c20
- Kyle's card (4:50 PM PST, in "Catch up on Slack and Justin's answers"): "Yes, reprice those three first". King
  (Worcester), Sale and Arozarena (Indianapolis) carry qualifying offers: FODS's pending bids (desk read 8:42 AM PST)
  show each at 1y $23,150,000, 46.30 points; the QO page names no pick cost ("Decide by Jan 20. Unchallenged QOs re-sign
  Jan 21 at 11:59 PM ET"), so the CBA's taxpayer row stands: 2nd + 5th and $1M ISBP, then 3rd + 6th.
- The ledger that afternoon: asks for King 5y $7.89M (an answer to Worcester's QO bid), Sale 2y $14.74M, Bohm 5y $9.64M
  and Arozarena 5y $9.10M awaiting his Approve; the three QO asks left to lapse, as his card said.
- `bids.py`: `qo_signings` prices each signing's picks on the draft board's plan (slot 24: $11.97M, then $9.69M; $1M
  of pool money on the first); a QO player's bid starts a point over the QO; the cost comes off his surplus
  (`fair_aav_less`); a third signing and `bidStrategy.skip` players are never targets; `qoCost.kept` is a QO player
  whose cost Kyle takes. `--only` rewrites only the named rows (his Dec 24 "keep the bid list"), moving backups up inside
  the budget; `must` still refuses a plan without its players (it refused the first write, rightly).
- Finding: at full pick value none of the three is worth his price alone (Sale's surplus about $10.9M, Arozarena's
  $10.1M, King's $2.6M). Options on the approved list: all three 1,662 PAR, Sale only 1,651 (1st by 59), none 1,587 (2nd,
  5 behind Jacksonville's 1,592), Sale and Arozarena 1,639. Card to Kyle, "Sale only" recommended; PR 327 opened on it
  (pnpm check 3,801 and the Python suite; CI passed). Kyle chose **"Sale only"** at 5:53 PM PST.
- The offseason autopilot thread noted "now" bids can reach his Approve before Jan 21 and `lateFrom` is Feb 1; both
  stay (a bid over a QO has to be in before Jan 21, 11:59 PM ET, and "now" does that).
