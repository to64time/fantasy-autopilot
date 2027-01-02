# Gwinnett's Rule V draft plan

Kyle, Jan 1 2027, 8:27 PM PST, his tap on the coordinator's card "Gwinnett Rule V draft plan": "Shows who you could
lose, who deserves a 40-man spot, and the best players to take from other teams. Protect and pick calls stay yours."
Built on his standing calls: compete for the NL East in 2027 (his card, Dec 10 2026), up to $30M over the 2027 tax line
($274M, his card of Dec 16 2026), no follow-up to Justin (his card, Jan 1 2027, 4:49 PM PST: "Don't send").

What it is: each morning, from stored reads only (no Browserless unit of its own), the plan says when the 40-man locks,
which Gwinnett minor leaguers another team could take, which of them deserve a 40-man spot, what a spot costs against
the ceiling, and which players from other teams are worth a pick. It moves nothing: Kyle protects and picks on FODS.

## Where it lives

| Part | File |
| --- | --- |
| The rules, each with its source and status | `leagues/baseball/rule5.json` |
| The planner (eligibility, calls, 40-man, money, picks, sections, push) | `packages/planner/src/mlb/rule5.ts` (`@fa/planner/mlb-rule5`) |
| FODS's eligible list, read each morning | the desk's window `rule5-eligible` (`leagues/baseball/desk.json`, marked `quiet`), next to the room (`rule5`) |
| The morning run | `apps/worker/src/lib/baseball-rule5.ts`, in the `baseball-rivals` task after the money plan |
| The site | `/baseball/rule5` (linked from the Baseball page) |
| Tests | `packages/planner/test/mlb-rule5.test.ts` (with a fast-check property: never more protections than open spots) |

## What the league has said, and what it has not

- **Dates:** FODS's AAA calendar: "2027-01-15: 40 Man Roster Locks (Rule V)" and "2027-01-15: Rule V Draft". The plan
  reads the calendar each morning; `dates` in the file stands in if a read has no Rule V row.
- **Justin, #general, Jan 1 2027:** he is adding the Rule V draft to AAA; owners should not protect anyone yet. So the
  plan names who to protect and says "not yet" until `protectOpen` is true.
- **The CBA** (2024-25, which Justin says is out of date) has no Rule V provision.
- **FODS:** the room (`/baseball/rule5-draft`) is closed and points to the Rule V Eligible list
  (`/baseball/rule5/eligible`), read once on Kyle's card "Read it now" (Jan 1, 8:52 PM PST) and by the desk each morning
  after: "Every owned minor leaguer (not on a 26-man or 40-man) whose Rule V year is 2027 or earlier. This list is the
  Rule V draft pool. High-A has no Rule V." 554 players in AAA, 13 of them Gwinnett's; columns Player (with an "R5"
  badge), Pos, MLB, FV, Fantasy Team, Rule V Year (2022-2026 only). It links an Offer-backs page
  (`/baseball/rule5/offer-backs`), not read yet. The recorded page, trimmed to four rows:
  `fixtures/baseball/fods/rule5-eligible-2027-01-02.html`.
- **FODS's R5 marks** on the roster pages (since Dec 31 2026; Gwinnett: Veach, Ager, Mueth 2027; Walton, Pinto, Snell
  2028; West 2029) are the Rule V year. None of the 2027 marks is on the list, so a mark of the draft's season or later is
  not in this draft. The roster pages show only 2027 on, so a player already eligible carries no mark: before the list
  is read, no mark means "not known".

Every rule in `rule5.json` has a status: `fods` (read on FODS), `commissioner` (Justin posted it), `working` (MLB's own
rule, used until Justin posts his) or `unknown` (nothing to go on; the plan counts nothing for it). On Jan 2 2027:

| Rule | Reading | Status |
| --- | --- | --- |
| Who can be taken | FODS's eligible list; before it is read, the R5 marks | fods |
| What protects a player | a 26-man or 40-man spot at the lock (FODS's list words) | fods |
| What a pick needs | an open 40-man spot | working |
| After a pick | on the picker's 26-man all 2027, or offered back | working |
| What a 40-man spot costs | the TC salary, $780,000 in 2027 | working |
| The price of a pick | not posted (MLB: $100,000) | unknown |
| Pick order | reverse standings, Gwinnett about 24th of 30 | working |
| How many picks | not posted | unknown |

**What is missing from Justin** (the plan goes on without it, marked on the page): whether a pick must stay on the
26-man (FODS has offer-backs, terms not posted); whether a player added to the 40-man gets the TC salary; the price,
rounds and order of the draft; when protection opens. Kyle decides whether to ask; no session messages Justin.

## How the plan decides

- **Eligible:** the list, once read, decides (by FODS player id, else name and team). Before that an R5 mark for 2027 or
  earlier means eligible, a later mark "safe this year", and no mark "not known".
- **Worth:** the model's dynasty value (`fixtures/models/mlb-values-2027.json`, the larger of value and prospect value),
  as on the draft board.
- **The other owners' protections** (a guess, `settings.othersProtect`): nobody has protected yet, so the list holds
  every owner's best prospects. Each other team is taken to protect its best eligible players worth $2.0M or more, up to
  its open 40-man spots less one (the Sunday rosters' counts). Teams with a full 40-man (Louisville, Omaha, Sugar Land
  on Dec 27) protect no one, so their prospects stay in the pool. The ranks below are among the players left.
- **Calls** for Gwinnett's eligible minor leaguers off the 40-man, ranked by worth among the players left:
  *protect* at $2.0M or more and within the top 30 (another team would likely take him); *your call* at $0.75M or more;
  *leave exposed* below; *check* when FODS has not said whether he is eligible and he is worth $0.75M or more. A planned
  40-man add (Spence, from the spring plan) is protected without using a spot.
- **Spots:** the 40-man at Opening Day = FODS's count today, minus the planned non-tenders and declines, plus the bid
  list's primaries and the planned adds; one spot kept open for the season. Protections past the open spots are marked.
  The squeeze is Opening Day, not the lock: non-tenders go by Jan 12 and signings land after Jan 21.
- **Money:** each added player costs the TC salary (a working reading) against the room under $274M that the deadline
  plan's money line gives (about $677K on Jan 1 with Abreu). A protection past the room says the ceiling goes unless a bid
  lands under its top or a planned tender goes: Kyle's call.
- **Picks:** other teams' eligible players by worth, with what each adds to Gwinnett's best 2027 lineup. Under the hold
  rule a pick fits only if he starts for Gwinnett or is worth $2.0M or more; "likely gone" when as many better players as
  picks come before Gwinnett's. The owners' likely protections are left out of the picks.

The planner's own lines (`settings`) are not league rules and can change without Justin.

## Pushes

One the first morning (the lock date, who to protect, the best picks, the money when a spot passes the room, how many
rules wait on Justin), then only on a change: FODS's list read for the first time, the protect list, the best picks, a
rule's status or text, protection opening, the room opening. At most one a Pacific day, title "Gwinnett: Rule V plan",
tapping to `/baseball/rule5`. The plan is saved after the push; a push that failed is saved as `untold` and the next
morning's push tells it first.

## First read (Jan 1 2027, evening, as of the morning of Jan 2)

From FODS's list, the desk's Jan 1 roster, the Dec 27 counts and the deadline plan's Jan 1 money (the run in the project
files' `mlb-rule5/first-plan-2027-01-02.md`): 147 of the 554 likely protected by their owners, 407 left.
- **Protect no one.** Gwinnett's best exposed are Tur ($5.7M, 47th of the 407 left), Parks ($3.1M, 95th), Horvath
  ($3.0M, 101st), Albertus ($2.7M, 110th): all too low for a team to spend a pick on. Essenburg, Spence and Walton are
  not on the list.
- **Picks likely there at 24:** Juarez (Omaha), Alejandro Nunez (Indianapolis), Osorio and Figueroa (Sugar Land), Jose
  Escobar (Salt Lake), Ekness (Worcester), all $7-9M prospects who would not start in 2027 (under the hold rule each sits
  on the 26-man all season).
- **Money:** $677K of room under $274M on the deadline plan's count of the Jan 1 bid list (with Abreu; PR 330, first run
  Sat Jan 2's morning; the trial read the Jan 1 morning run, $537K on the list before it). Each added player costs about
  $780K (working), so any pick passes the ceiling unless a bid lands under its top or a planned tender goes. Kyle's call.
  The plan reads the room from that morning's deadline run, so it follows the bid list by itself.

## When Justin posts his rules

Change each rule's `value`, `status` (`commissioner`) and `source` (add the source to `sources`) in
`leagues/baseball/rule5.json`, and `protectOpen` when he opens protection. A protected list in place of the 40-man is
`protect: { "list": n }`; no hold rule is `hold: "none"`; a free spot is `spotCost: 0`. A merge that changes `leagues/`
deploys itself; the next morning's plan follows and pushes which rules changed.
