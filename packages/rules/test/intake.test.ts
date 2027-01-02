import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LeagueIntake, checkIntake, checkRulesetQuotes, loadRuleset, normalizeForQuote, promoteIntake, quoteFound, quoteMatch, requireRuleset, rosterCapacity, validateLineup, MINORS, type IntakeField } from "../src/index";

const root = new URL("../../../", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const template = LeagueIntake.parse(read("leagues/templates/mlb-dynasty.intake.json"));
const baseball = LeagueIntake.parse(read("leagues/baseball/intake.json"));
/** The intake as it stood on Dec 9 2026 (Kyle's words and the league's Slack, before the CBA): the hand-filled tests start from it. */
const before = LeagueIntake.parse(read("fixtures/rules/baseball-intake-2026-12-09.json"));
const text = (p: string) => readFileSync(new URL(p, root), "utf8");
const kyleText = text("leagues/baseball/sources/kyle-2026-12-08.txt");
const slackText = text("leagues/baseball/sources/slack-2026-12-09.txt");
const texts = (...more: Array<[string, string]>) => new Map<string, string>([["kyle-2026-12-08", kyleText], ["slack-2026-12-09", slackText], ...more]);
const allTexts = () =>
  texts(
    ["aaa-cba", text("leagues/baseball/cba/aaa-cba.txt")],
    ["fods-2026-12-10", text("leagues/baseball/sources/fods-2026-12-10.txt")],
    ["justin-2026-12-29", text("leagues/baseball/sources/justin-2026-12-29.txt")],
    ["slack-2026-12-30", text("leagues/baseball/sources/slack-2026-12-30.txt")],
  );

describe("quotes", () => {
  it("matches across curly quotes, dashes, case and line breaks", () => {
    const text = "Players signed in the\noffseason may not be traded until November 15th — that’s final.";
    expect(quoteFound("players signed in the offseason may not be traded until November 15th - that's final.", text)).toBe(true);
    expect(normalizeForQuote("A  B\n\nC")).toBe("a b c");
  });
  it("takes an ellipsis as a cut and brackets as the reader's words, in order", () => {
    const text = "The trade is reversed if (A) the roster is over the limit; (B) payment is late; (C) it is lopsided.";
    expect(quoteFound("The trade is reversed if ... (C) it is lopsided.", text)).toBe(true);
    expect(quoteFound("(C) it is lopsided ... The trade is reversed", text)).toBe(false);
    expect(quoteFound("The trade [of players] is reversed if", text)).toBe(true);
  });
  it("forgives a PDF's split words but not changed words", () => {
    const text = "seeded 1 -6. This DPE can be us ed as a trade exception";
    expect(quoteMatch("seeded 1-6. This DPE can be used as a trade exception", text)).toBe("spacing");
    expect(quoteMatch("This DPE may be used", text)).toBe("missing");
  });
  it("every committed ruleset's quotes are word for word in the source texts the repo holds (audit H-15)", () => {
    const listing: Record<string, string[]> = {};
    const hawks = checkRulesetQuotes(requireRuleset(read("leagues/hawks/ruleset.v1.json")), new Map([
      ["cba-2026-27", text("leagues/hawks/cba/Dynasty-Association-CBA-2026-27-2026-10-09.txt")],
      ["slack-picks-2026-12-20", text("leagues/hawks/sources/slack-2026-12-20-picks.txt")],
    ]));
    expect(hawks.checked).toBeGreaterThanOrEqual(30);
    listing.hawks = hawks.notVerbatim.map((q) => `${q.at}: ${q.quote}`);
    const baseball = checkRulesetQuotes(loadRuleset(read("leagues/baseball/ruleset.v1.json")).ruleset!, new Map([
      ["aaa-cba", text("leagues/baseball/cba/aaa-cba.txt")],
      ["fods-2026-12-10", text("leagues/baseball/sources/fods-2026-12-10.txt")],
      ["kyle-2026-12-08", text("leagues/baseball/sources/kyle-2026-12-08.txt")],
      ["slack-2026-12-09", text("leagues/baseball/sources/slack-2026-12-09.txt")],
      ["justin-2026-12-29", text("leagues/baseball/sources/justin-2026-12-29.txt")],
      ["slack-2026-12-30", text("leagues/baseball/sources/slack-2026-12-30.txt")],
    ]));
    expect(baseball.checked).toBeGreaterThan(0);
    expect(baseball.unchecked).toBe(0);
    listing.baseball = baseball.notVerbatim.map((q) => `${q.at}: ${q.quote}`);
    // The listing: a quote that is not verbatim shows here by its place in the file. The Hawks' one paraphrase
    // (provision matchup-tiebreakers) now marks its cuts with an ellipsis.
    expect(listing).toEqual({ hawks: [], baseball: [] });
  });
  it("lists a paraphrase by its place, and counts a quote whose source has no text as unchecked", () => {
    const raw = read("leagues/hawks/ruleset.v1.json") as { provisions: Array<{ id: string; source: { quote?: string } }> };
    raw.provisions.find((p) => p.id === "matchup-tiebreakers")!.source.quote = "1. Bench Fantasy Points 2. NBA Game Points Scored 3. NBA Game Assists Recorded 4. Coin Flip";
    const cba = readFileSync(new URL("leagues/hawks/cba/Dynasty-Association-CBA-2026-27-2026-10-09.txt", root), "utf8");
    const r = checkRulesetQuotes(requireRuleset(raw), new Map([["cba-2026-27", cba]]));
    expect(r.notVerbatim).toEqual([{ at: "provisions[matchup-tiebreakers].source", source: "cba-2026-27", quote: expect.stringContaining("Bench Fantasy Points") }]);
    expect(r.unchecked).toBeGreaterThan(0);
    expect(checkRulesetQuotes(requireRuleset(raw), new Map()).checked).toBe(0);
  });
});

describe("the MLB intake", () => {
  it("the template is blank and clean", () => {
    const r = checkIntake(template);
    expect(r.ok).toBe(true);
    expect(r.counts.unknown).toBe(template.fields.length);
    expect(r.blocking.length).toBe(template.fields.filter((f) => f.required).length);
    expect(promoteIntake(template).ruleset).toBeUndefined();
  });

  it("the baseball league's answers cite the AAA CBA, FODS's pages, Kyle's words, the Slack and the commissioner's answers, found word for word", () => {
    const r = checkIntake(baseball, allTexts());
    expect(r.ok).toBe(true);
    expect(r.issues).toEqual([]);
    expect(r.quotes).toEqual({ checked: 90, found: 90, unchecked: 0 });
    expect(r.blocking).toEqual([]);
    const answered = Object.fromEntries(baseball.fields.filter((f) => f.status === "answered").map((f) => [f.id, f.answer]));
    expect(answered).toMatchObject({ "league.platform": "fods", "league.teams": 30, "league.season": 2027, "scoring.type": "points", "roster.bench": 11, "roster.minors": 100, "lineup.cadence": "daily", "trades.review": "commissioner", "contracts.capType": "luxury-tax-only" });
    // The CBA's 9 kinds of slot stay the best reading while the commissioner's 1-SP rotation (Dec 29 2026) waits on
    // his tutorial: a doubt, not settled.
    const starters = baseball.fields.find((f) => f.id === "roster.starters")!;
    expect(starters.status).toBe("doubt");
    expect(starters.answer).toHaveLength(9);
    // The commissioner settled the fees (Dec 29 2026) and FODS's calendar gives the 2027 dates.
    expect(answered["contracts.fees"]).toContain("about $100");
    expect(answered["calendar.keyDates"]).toContain("2027-03-24: Opening Day");
    // The scoring is known line by line; an intentional walk scores 1.5 (the commissioner); the doubt left is the fielding points.
    const scoring = baseball.fields.find((f) => f.id === "scoring.rules")!;
    expect(scoring.status).toBe("doubt");
    expect(scoring.commissionerQuestion).toContain("fielding");
    expect((scoring.answer as { rules: Array<{ stat: string; points: number }> }).rules.find((x) => x.stat === "p_qs")?.points).toBe(7);
    expect(r.forCommissioner.map((q) => q.id).sort()).toEqual(["league.firstDay", "lineup.lock", "roster.starters", "scoring.rules", "takeover.terms", "trades.deadline"]);
    expect(baseball.fields.map((f) => f.id)).toEqual(template.fields.map((f) => f.id));
  });

  it("the Dec 9 intake (before the CBA) still checks clean", () => {
    const r = checkIntake(before, texts());
    expect(r.ok).toBe(true);
    expect(r.quotes).toEqual({ checked: 10, found: 10, unchecked: 0 });
  });

  it("promotes to the draft ruleset kept in the repo, whose doubts are provisions", () => {
    const res = promoteIntake(baseball, allTexts());
    expect(res.missing).toEqual([]);
    expect(res.ruleset).toEqual(requireRuleset(read("leagues/baseball/ruleset.v1.json")));
    expect(loadRuleset(res.ruleset!).ok).toBe(true);
    expect(res.ruleset!.provisions.map((p) => [p.id, p.status])).toEqual([
      ["cba-out-of-date", "ask-commissioner"],
      ["pitcher-single-role", "manual-only"],
      ["trade-cover-current-season", "manual-only"],
      ["fa-bid-years", "manual-only"],
      ["tc-salary-2027", "manual-only"],
      ["fypd-room-and-clock", "manual-only"],
      ["intake-league-firstDay", "ask-commissioner"],
      ["intake-scoring-rules", "disputed"],
      ["intake-roster-starters", "disputed"],
      ["intake-lineup-lock", "disputed"],
      ["intake-trades-deadline", "ask-commissioner"],
      ["intake-takeover-terms", "disputed"],
    ]);
  });

  it("flags an answer without a source, a wrong shape, a misquote, an unlisted source", () => {
    const bad = structuredClone(before);
    const set = (id: string, patch: Partial<IntakeField>) => Object.assign(bad.fields.find((f) => f.id === id)!, patch);
    set("roster.bench", { status: "answered", answer: 5 });
    set("league.teams", { status: "answered", answer: "twelve", source: { source: "kyle-2026-12-08" } });
    set("league.format", { source: { source: "kyle-2026-12-08", quote: "redraft every year" } });
    set("waivers.type", { status: "answered", answer: "faab", source: { source: "cba" } });
    const r = checkIntake(bad, texts());
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => `${i.code}:${i.field}`).sort()).toEqual(["answer-shape:league.teams", "no-source:roster.bench", "quote-not-found:league.format", "unknown-source:waivers.type"]);
  });
});

/** A small league filled in by hand: what a session would write after reading a CBA. */
function filled(): LeagueIntake {
  const x = structuredClone(before);
  x.sources.push({ id: "cba", title: "The league's CBA", kind: "cba", capturedAt: "2027-01-10", textPath: "leagues/baseball/cba/cba.txt" });
  const cbaRef = (quote: string) => ({ source: "cba", locator: "Pg. 1", quote });
  const answers: Record<string, [unknown, string]> = {
    "league.season": [2027, "The 2027 season"],
    "scoring.type": ["h2h-each-category", "Head-to-head, each category"],
    "scoring.rules": [
      {
        kind: "categories",
        format: "h2h-each-category",
        categories: [
          { id: "hr", stat: "b_hr", higherIsBetter: true, source: cbaRef("HR") },
          { id: "nsb", stat: "nsb", higherIsBetter: true, sumOf: [{ stat: "b_sb", sign: 1 }, { stat: "b_cs", sign: -1 }], source: cbaRef("Net steals") },
          { id: "era", stat: "era", higherIsBetter: false, ratioOf: { num: "p_er", den: "p_outs", scale: 27 }, qualifier: { stat: "p_outs", atLeast: 60, effect: "lose" }, source: cbaRef("ERA") },
          { id: "whip", stat: "whip", higherIsBetter: false, ratioOf: { num: ["p_h", "p_bb"], den: "p_outs", scale: 3 }, source: cbaRef("WHIP") },
        ],
      },
      "Head-to-head, each category",
    ],
    "roster.starters": [[{ slot: "C", count: 1, eligible: ["C"] }, { slot: "OF", count: 3, eligible: ["OF"] }, { slot: "UT", count: 1, eligible: ["C", "1B", "OF"] }, { slot: "P", count: 4, eligible: ["SP", "RP"] }], "Lineups: C, 3 OF, UT, 4 P"],
    "roster.bench": [4, "4 bench"],
    "roster.ir": [2, "2 IL"],
    "roster.minors": [5, "5 minor league spots"],
    "lineup.cadence": ["daily", "Daily lineups"],
    "lineup.lock": ["player-game-start", "lock at game time"],
    "waivers.type": ["faab", "FAAB of $100"],
    "waivers.faabBudget": [100, "FAAB of $100"],
    "trades.review": ["commissioner", "The commissioner reviews trades"],
  };
  for (const f of x.fields) {
    const a = answers[f.id];
    if (a) Object.assign(f, { status: "answered", answer: a[0], source: cbaRef(a[1]) });
  }
  Object.assign(x.fields.find((f) => f.id === "trades.deadline")!, { status: "doubt", answer: "2027-07-31", source: cbaRef("The trade deadline"), commissionerQuestion: "Is the deadline July 31 or the MLB deadline?" });
  Object.assign(x.fields.find((f) => f.id === "contracts.release")!, { status: "ask-commissioner", commissionerQuestion: "What does a release cost?" });
  return x;
}
const CBA_TEXT = "The 2027 season. Head-to-head, each category: HR, Net steals, ERA, WHIP. Lineups: C, 3 OF, UT, 4 P; 4 bench; 2 IL; 5 minor league spots. Daily lineups that lock at game time. FAAB of $100. The commissioner reviews trades. The trade deadline is the MLB deadline.";

describe("promoting an intake", () => {
  it("builds a valid draft ruleset; doubts and open questions become provisions", () => {
    const res = promoteIntake(filled(), texts(["cba", CBA_TEXT]));
    expect(res.missing).toEqual([]);
    expect(res.ruleset).toBeDefined();
    const rs = res.ruleset!;
    // The platform is a doubt (FODS on the commissioner's word, Fantrax on Kyle's card): the draft takes the doubt's answer
    // and carries the doubt as a disputed provision until Kyle or the commissioner settles it.
    expect(rs).toMatchObject({ leagueId: "baseball", sport: "mlb", platform: "fods", status: "draft", version: 1, effective: { season: 2027 } });
    expect(rs.waivers).toMatchObject({ type: "faab", faab: { budget: 100, minBid: 0 } });
    expect(rs.trades.deadline).toBe("2027-07-31");
    expect(rs.roster.minors?.count).toBe(5);
    expect(rosterCapacity(rs)).toBe(1 + 3 + 1 + 4 + 4 + 2 + 5);
    expect(rs.provisions.map((p) => [p.id, p.status])).toEqual([
      ["intake-league-platform", "disputed"],
      ["intake-trades-deadline", "disputed"],
      ["intake-contracts-release", "ask-commissioner"],
      ["intake-draft-rookieDraft", "disputed"],
      ["intake-takeover-team", "disputed"],
      ["intake-takeover-terms", "disputed"],
    ]);
    expect(loadRuleset(rs).ok).toBe(true);
    // A doubt's quote is checked like any answer's (it rests on the CBA's words even when the reading is unsure).
    expect(res.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("builds nothing while a required field is unknown", () => {
    const x = filled();
    Object.assign(x.fields.find((f) => f.id === "lineup.lock")!, { status: "unknown", answer: undefined, source: undefined });
    const res = promoteIntake(x);
    expect(res.ruleset).toBeUndefined();
    expect(res.missing).toEqual(["lineup.lock"]);
  });

  it("a minor-league slot holds only players the site flags as eligible", () => {
    const rs = promoteIntake(filled(), texts(["cba", CBA_TEXT])).ruleset!;
    const roster = [
      { id: "kid", positions: ["SS"], minorsEligible: true },
      { id: "vet", positions: ["OF"] },
    ];
    const v = validateLineup(rs, roster, [{ slot: MINORS, playerId: "kid" }, { slot: MINORS, playerId: "vet" }]);
    expect(v.filter((x) => x.code === "ineligible").map((x) => x.playerId)).toEqual(["vet"]);
  });
});
