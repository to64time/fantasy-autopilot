# The league intake: a new league's rules, before and after they are known

Kyle, Dec 8 2026: "im going to add a baseball team very soon so that will be a brand new league. how can we get ready
for that before we know the rules and the cba?"; "yes lets get to work". What he has said so far: "dynasty, same site as
baseball [basketball], will have a differentt cba cause it baseball but kinda like the nba, and im taking over a team";
his card: **"Fantrax plus FODS, like Hawks"**.

A ruleset (`leagues/<league>/ruleset.v1.json`) is only written once every rule in it is known and cited (hard rule 2).
Until then a league has an **intake**: every rule the system needs as a question with an answer slot. Reading the
league's documents fills it; a deterministic check (`pnpm league:intake`) proves each answer rests on the words it
cites; when nothing required is unknown, it becomes the draft ruleset Kyle accepts.

## Files
- `leagues/templates/mlb-dynasty.intake.json`: the blank intake for a dynasty baseball league (50 questions in 9
  sections: League, Scoring, Roster, Lineups, Transactions, Contracts & cap, Draft, Calendar, Takeover; 12 required for
  a ruleset). Another sport gets its own template the same way.
- `leagues/baseball/intake.json`: Kyle's league, the Gwinnett Stripers in the Moneyball Dynasty AAA league (Dec 10
  2026; Justin's answers added Jan 1 2027): 39 of 50 answered, 4 doubts and 2 open questions for the commissioner,
  every required field answered, 90 of 90 quotes found in `leagues/baseball/cba/aaa-cba.txt` (the AAA CBA, which
  Justin says is out of date), `sources/fods-2026-12-10.txt` (FODS's scoring, lineup, ids, calendar),
  `sources/slack-2026-12-09.txt`, `sources/kyle-2026-12-08.txt`, `sources/justin-2026-12-29.txt` (a summary of his
  DM answers, not his words: the repo is public) and `sources/slack-2026-12-30.txt` (his league posts and the 2027
  calendar). Its draft
  ruleset is `leagues/baseball/ruleset.v1.json` (`--promote`; the tests check the two stay in step). The Dec 9 intake
  is kept as `fixtures/rules/baseball-intake-2026-12-09.json` for the tests that fill an intake by hand.
- `@fa/rules` `intake.ts`: the format (`LeagueIntake`), `checkIntake`, `quoteMatch`, `promoteIntake`.
- `tools/league-intake.ts`: `pnpm league:intake [file] [--promote out] [--json]`, and
  `pnpm league:intake --ruleset <ruleset> --text <source id>=<text file>` to check an existing ruleset's quotes.

## A field
`id`, `section`, `question`, `why` (what the system does with it), `kind` (text, boolean, integer, number, date, enum
with `options`, text-list, or `json:scoring` / `json:starters` / `json:limits` / `json:cap` / `json:provisions`, checked
against that part of the ruleset schema), `required` (needed for a ruleset), and the answer part:
- `status`: **unknown** (not read yet); **answered** (with `answer` and `source`); **doubt** (read, but the wording is
  unclear or two documents disagree: the answer is the best reading, never treated as settled);
  **ask-commissioner** (the documents do not say).
- `source`: `{ source, locator, quote, note }`, the source listed in the intake's `sources` (a CBA, rulebook, the
  site's settings page, Kyle's own words), the page or section, and the exact words.
- `commissionerQuestion`: for a doubt or an open question, the sentence to ask.

## What the check proves (`checkIntake`)
- every answered or doubtful field cites a listed source; no unknown field holds an answer;
- every answer has its field's shape (a scoring block parses as the ruleset's `Scoring`, a date is a date, a choice is
  one of its options);
- every quote is in its source's text word for word, after only these allowances: case, curly quotes and dashes,
  spacing and line breaks, a PDF's split words ("us ed"), "..." as a cut (each part in order), "[...]" as the reader's
  words. A source names its text with `textPath` (.txt or .md in the repo; a PDF is read into text first, as
  `leagues/hawks/cba/` has both). A quote without a text is counted unchecked, never as found;
- every CBA or rulebook answer has a quote (a warning when not), every doubt has its question for the commissioner.

On the Hawks' ruleset as a trial (Dec 8): 30 of its 31 CBA quotes are found in the CBA's text; the one not found
(provision `tiebreakers`, Pg. 4) leaves out "(Actual NBA Points Scored)" and runs across a page break, so it is a
paraphrase, not a quote. It changes no rule.

## Promotion (`promoteIntake`, `--promote`)
Once no required field is unknown and the check has no error: the draft ruleset (version 1, status `draft`) with the
platform, season, scoring, roster (minor-league slots included), lineup, waivers, trades, usage limits and, if the CBA
has the NBA league's shape, the cap. Each doubt becomes a `disputed` provision and each open question an
`ask-commissioner` provision (moves that depend on them need Kyle's approval, as the Hawks' open provisions do). The
ruleset loader checks it again. A template is never promoted.

## When the baseball league's documents arrive (the runbook)
1. Save the CBA as it came (PDF) and as text in `leagues/baseball/cba/` (the Hawks' way), the Fantrax settings pages
   as text in `leagues/baseball/sources/`, and add each to the intake's `sources` with its `textPath`.
2. A Claude session reads each document and fills the fields, one at a time: the answer, its source with the page and
   the words, `doubt` where unsure, `ask-commissioner` where the documents are silent. Rules the documents add that no
   field asks about go in `provisions` (e.g. arbitration, the 40-man, service time).
3. `pnpm league:intake` until it has no error; send Kyle the questions for the commissioner (he asks them; the admin
   desk can draft them).
4. `pnpm league:intake --promote leagues/baseball/ruleset.v1.json`; Kyle reads it and accepts it (status `accepted`).
5. Register the league: its entry in `leagues/leagues.json` (sport `mlb`, platform `fantrax`, the ids; every
   `automation` level `observe`), its block in `leagues/autopilot.json` (every kind `shadow`: a kind not listed is
   shadow), `pnpm db:seed` / Set up database (migration 0019 adds `mlb` to the database's sport enum). The worker and
   the site leave an MLB league alone until its jobs exist: no ladder types, no NFL or NBA job runs for it.
6. The contracts (FODS) and Fantrax connectors are reused as the Hawks use them; the projections and values come from
   the projection thread's work ("Build the baseball projection model"), scored by this league's ruleset.

## Baseball in the rules (Dec 8 2026)
- `sport: "mlb"`; MLB rulesets take effect by date, like the NBA's.
- Stat keys: `packages/ingest/src/mlb/lines.ts` (b_* batting, p_* pitching; derived b_tb, b_xbh, b_nsb, p_ip by
  `withDerivedMlbStats`).
- Points rules may apply to `"*"`: any player whose line has the stat (a two-way player scores both sides).
- Categories: ratios with a scale (ERA `27 × p_er / p_outs`, WHIP `3 × (p_h + p_bb) / p_outs`), sums in the numerator
  or denominator (OBP), signed sums for net stats (`sumOf`: SB − CS), and a qualifier (an innings minimum: below it the
  category is lost, or left out). `@fa/scoring` `categoryValue`, `compareCategories` (head-to-head), `rotoPoints`.
- Roster `minors` (slot `MIN`, held only by players the site flags `minorsEligible`), and `limits` (innings caps, starts
  per week, games per position).
- The cap: `contracts.cap` is the Hawks' cap schema; a baseball CBA of another shape keeps its rules as provisions until
  the checks for it are written.
