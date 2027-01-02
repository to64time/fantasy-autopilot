/**
 * The baseball GM desk's rules (Kyle, Dec 10 2026: "and start on 1"; docs/BASEBALL-DESK.md) on small reads: the first
 * read is one summary, a quiet morning pushes nothing, and each kind of news that matters makes one line of the push
 * (a move with Gwinnett, a trade, a division rival's signing, a window changing, the calendar, a date 7/3/1/0 days
 * away, new bids and waivers, a roster or contract change, a count over its limit), most important first.
 */
import { describe, expect, it } from "vitest";
import {
  type BaseballActivity,
  type BaseballDeskConfig,
  type BaseballDeskRead,
  type BaseballRosterPage,
  buildBaseballDesk,
  calendarDay,
  deskBaseline,
  keptActivity,
  money,
  newMoves,
  rosterChanges,
  rostersDue,
} from "../src/mlb/desk";

const config: BaseballDeskConfig = {
  leagueId: "22222222-2222-2222-2222-222222222222",
  league: "AAA",
  myTeam: { id: "gw", name: "Gwinnett Stripers" },
  division: { name: "NL East", teams: ["Lehigh Valley IronPigs", "Syracuse Mets", "Jacksonville Jumbo Shrimp", "Gwinnett Stripers", "Rochester Red Wings"] },
  teams: [{ id: "gw", name: "Gwinnett Stripers" }],
  rostersWeekday: 1,
  deadlineDays: 7,
  windows: [
    { key: "team-control", label: "Team control" },
    { key: "draft-room", label: "Draft room" },
  ],
};

const roster = (over: Partial<BaseballRosterPage> = {}): BaseballRosterPage => ({
  team: "Gwinnett Stripers",
  owner: "to64time",
  counts: { "26-Man": { n: 25, max: 26 }, "40-Man": { n: 40, max: 40 }, "SP on 26-Man": { n: 6, max: 6 }, Minors: { n: 80 }, Extensions: { n: 3, max: 2, note: "Brandon Woodruff, David Peterson, Tyler Stephenson" } },
  financials: { "Total Payroll": { "2027": 217_373_067 }, "Luxury Tax Limit": { "2027": 244_000_000 }, "Tax Space (+/-)": { "2027": 26_626_933 }, "Dead Cap": { "2026": 3_505_000 } },
  years: ["2026", "2027"],
  players: [
    { id: "p1", name: "Pedro Pages", milb: false, positions: ["C"], mlbTeam: "STL", fpts: 58.5, status: "forty-minors", statusText: "40-Man (Minors)", section: "40-Man Roster (Minors)", contract: { "2026": 760_000, "2027": "TC" } },
    { id: "p2", name: "Yandy Diaz", milb: false, positions: ["1B", "DH"], mlbTeam: "TB", status: "active", statusText: "Active (26-Man)", section: "26-Man Roster", contract: { "2026": 6_000_000, "2027": "UFA" } },
  ],
  deadCap: [],
  sections: [],
  ...over,
});

const move = (at: string, type: string, team: string, details: string): BaseballActivity => ({ at, type, league: "AAA", team, details });
const old = [move("2026-11-28T02:07:00.000Z", "Roster Move", "Rochester Red Wings", "Rochester Red Wings promoted Braden Montgomery to 40-Man roster")];
const state = (title: string, text: string) => ({ title, text: `${title} ${text}`, tables: [] });

const base = (over: Partial<BaseballDeskRead> = {}): BaseballDeskRead => ({
  readAt: "2026-12-11T16:30:00.000Z",
  myTeam: roster(),
  activity: old,
  bids: [],
  waivers: [],
  tradeBlock: [{ team: "Rochester Red Wings", name: "Some Reliever", positions: ["RP"], contract: {}, notes: "make an offer" }],
  calendars: [
    { year: 2026, dates: [{ date: "Wed, Jul 15", event: "Trade Deadline", when: "passed" }] },
    { year: 2027, dates: [], empty: "No dates set for 2027 yet." },
  ],
  windows: { "team-control": state("Team Control", "The commissioner hasn't set the 2026 TC salary yet."), "draft-room": state("Draft Room is Closed", "The commissioner team has not opened the draft room yet.") },
  missed: [],
  ...over,
});

describe("the baseball desk", () => {
  it("sends one summary on the first read", () => {
    const d = buildBaseballDesk({ now: new Date("2026-12-11T16:30:00Z"), config, read: base() });
    expect(d.first).toBe(true);
    expect(d.push!.title).toBe("Gwinnett Stripers desk is on");
    expect(d.push!.body).toBe(
      [
        "26-man 25/26 · 40-man 40/40 (full) · SP on the 26-man 6/6 · minors 80; 2027 payroll $217.4M: $26.6M under the $244M tax line",
        "The last AAA move on FODS: Nov 27 · Roster Move: Rochester Red Wings promoted Braden Montgomery to 40-Man roster",
        "2027: No dates set for 2027 yet.",
        "From now on: a push only when something changes that matters.",
      ].join("\n"),
    );
    expect(d.sections.map((s) => s.id)).toEqual(["matters", "team", "moves", "market", "windows", "calendar", "slack", "reads"]);
    expect(d.sections.find((s) => s.id === "team")!.lines).toContain("Extensions 3/2 (Brandon Woodruff, David Peterson, Tyler Stephenson): FODS shows more than the limit, a question for the commissioner");
    expect(d.team!.taxSpace["2027"]).toBe(26_626_933);
  });

  it("pushes nothing on a quiet morning", () => {
    const d = buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config, read: base({ readAt: "2026-12-12T16:30:00.000Z" }), previous: base() });
    expect(d.matters).toEqual([]);
    expect(d.push).toBeUndefined();
    expect(d.sections[0]!.lines).toEqual(["Nothing new that needs you."]);
    expect(d.sections.find((s) => s.id === "moves")!.lines[0]).toMatch(/^No AAA moves since Fri, Dec 11/);
    expect(d.sections.find((s) => s.id === "team")!.lines).toContain("No change on the roster since the last read.");
  });

  it("stores a quiet window's change without pushing it, and names at most 12 of Gwinnett's rows", () => {
    const quiet: BaseballDeskConfig = { ...config, windows: [...config.windows, { key: "rule5-eligible", label: "Rule V eligible list", quiet: true }] };
    const row = (i: number, team: string) => ({ cells: { Player: `Kid ${i}`, "Fantasy Team": team } });
    const list = (n: number) => ({ title: "Rule V Eligible", text: `Rule V Eligible ${n} eligible players.`, tables: [{ headers: ["Player", "Fantasy Team"], rows: [...Array.from({ length: n }, (_, i) => row(i + 1, "Gwinnett Stripers")), row(99, "Durham Bulls")] }] });
    const before = base({ windows: { ...base().windows, "rule5-eligible": list(13) } });
    const after = base({ readAt: "2026-12-12T16:30:00.000Z", windows: { ...base().windows, "rule5-eligible": list(14) } });
    const d = buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config: quiet, read: after, previous: before });
    expect(d.matters).toEqual([]);
    expect(d.push).toBeUndefined();
    const line = d.sections.find((s) => s.id === "windows")!.lines.find((l) => l.startsWith("Rule V eligible list"))!;
    expect(line).toContain("Yours: Kid 1, Kid 2, Kid 3, Kid 4, Kid 5, Kid 6, Kid 7, Kid 8, Kid 9, Kid 10, Kid 11, Kid 12 and 2 more.");
    expect(line).not.toContain("Kid 99");
  });

  it("puts each kind of news that matters in the push, most important first", () => {
    const fresh = [
      move("2026-12-12T15:00:00.000Z", "Trade", "Gwinnett Stripers", "Gwinnett Stripers traded Yandy Diaz to Durham Bulls for a 2027 2nd"),
      move("2026-12-12T14:00:00.000Z", "Trade", "Reno Aces", "Reno Aces traded Clay Holmes to Durham Bulls"),
      move("2026-12-12T13:00:00.000Z", "Added Player", "Syracuse Mets", "Syracuse Mets signed Nick Martinez"),
      move("2026-12-12T12:00:00.000Z", "Roster Move", "Reno Aces", "Reno Aces optioned Matt Waldron to minors"),
    ];
    const read = base({
      readAt: "2026-12-12T16:30:00.000Z",
      myTeam: roster({
        counts: { ...roster().counts, "40-Man": { n: 41, max: 40 } },
        players: [{ ...roster().players[0]!, contract: { "2026": 760_000, "2027": 780_000 } }],
      }),
      activity: [...fresh, ...old],
      bids: [{ cells: { Player: "Eduardo Rodriguez", Position: "SP", "High Bidder": "Durham Bulls", Years: "1", AAV: "$23,150,000" }, playerId: "er" }],
      waivers: [{ cells: { Player: "Leonardo Jimenez", Position: "SS", "MLB Team": "TOR", Expires: "17h 15m left" }, playerId: "lj" }],
      calendars: [
        { year: 2026, dates: [{ date: "Sat, Dec 19", event: "Non-Tender Deadline", when: "upcoming" }] },
        { year: 2027, dates: [{ date: "Thu, Mar 25", event: "Opening Day", when: "upcoming" }] },
      ],
      windows: { "team-control": state("Team Control", "The 2026 TC salary is $780,000."), "draft-room": base().windows!["draft-room"]! },
    });
    const d = buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config, read, previous: base() });
    expect(d.matters).toEqual([
      "Over the limit: 40-Man 41/40",
      "Your roster: Pedro Pages's contract: 2027 TC → $780K; Gone: Yandy Diaz (was Active (26-Man))",
      "Gwinnett Stripers: Gwinnett Stripers traded Yandy Diaz to Durham Bulls for a 2027 2nd",
      "Trade: Reno Aces traded Clay Holmes to Durham Bulls",
      "NL East: Syracuse Mets signed Nick Martinez",
      "and 1 other AAA move",
      "Free agency: 1 new bid (Eduardo Rodriguez)",
      "On waivers: Leonardo Jimenez (SS)",
      "Team control on FODS: The 2026 TC salary is $780,000.",
      "2026 calendar: Non-Tender Deadline Sat, Dec 19",
      "In 7 days: Non-Tender Deadline (Sat, Dec 19)",
      "2027 calendar: Opening Day Thu, Mar 25",
    ]);
    expect(d.push!.title).toBe("Gwinnett Stripers desk, Sat, Dec 12");
    expect(d.push!.body.split("\n")).toHaveLength(7);
    expect(d.push!.body.split("\n").at(-1)).toBe("and 6 more on the site");
    expect(d.sections.find((s) => s.id === "moves")!.lines[0]).toBe("4 AAA moves since Fri, Dec 11, 8:30 AM:");
    expect(d.sections.find((s) => s.id === "calendar")!.lines).toContain("Opening Day: Thu, Mar 25 2027 (in 103 days)");
  });

  it("says a page was not read instead of saying there is nothing on it (audit B-57)", () => {
    const read = base({ readAt: "2026-12-12T16:30:00.000Z", bids: undefined, waivers: undefined, tradeBlock: undefined, missed: [{ page: "pending bids", error: "HTTP 502" }] });
    const previous = base({ bids: [{ cells: { Player: "Eduardo Rodriguez" }, playerId: "er" }] });
    const d = buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config, read, previous });
    const market = d.sections.find((s) => s.id === "market")!.lines;
    expect(market).toEqual(["AAA's pending free-agent bids: not read this morning.", "AAA's waiver wire: not read this morning.", "Trade block: not read this morning."]);
    expect(market.join(" ")).not.toMatch(/No pending|Nobody on|0 players/);
    // The morning after, the part is compared with the last read that had it: nothing old comes back as new.
    const next = buildBaseballDesk({ now: new Date("2026-12-13T16:30:00Z"), config, read: base({ readAt: "2026-12-13T16:30:00.000Z", bids: previous.bids }), previous: { ...read, bids: undefined } });
    expect(next.matters.join(" ")).not.toMatch(/new bid/);
    expect(buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config, read: base({ readAt: "2026-12-12T16:30:00.000Z" }), previous: base() }).sections.find((s) => s.id === "market")!.lines.slice(0, 2)).toEqual(["No pending free-agent bids in AAA.", "Nobody on AAA's waiver wire."]);
  });

  it("tells a countdown mark the desk missed at the next read, once per mark (audit R-29)", () => {
    const cal = [{ year: 2026, dates: [{ date: "Sat, Dec 19", event: "Non-Tender Deadline", when: "upcoming" }] }];
    const run = (day: string, previous: BaseballDeskRead) => {
      const read = base({ readAt: `${day}T16:30:00.000Z`, calendars: cal });
      const d = buildBaseballDesk({ now: new Date(`${day}T16:30:00Z`), config, read, previous });
      return { d, read: { ...read, countdownTold: d.countdownTold } as BaseballDeskRead };
    };
    const countdown = (d: { matters: string[] }) => d.matters.filter((m) => /Non-Tender Deadline \(/.test(m));
    // Dec 12, 7 days out: told. Dec 13 to 15: nothing new.
    const d12 = run("2026-12-12", base({ calendars: cal, countdownTold: {} }));
    expect(countdown(d12.d)).toEqual(["In 7 days: Non-Tender Deadline (Sat, Dec 19)"]);
    const d13 = run("2026-12-13", d12.read);
    expect(countdown(d13.d)).toEqual([]);
    // No desk on Dec 16 (the 3-day mark): the Dec 17 read tells it, and Dec 17's second read does not again.
    const d17 = run("2026-12-17", d13.read);
    expect(countdown(d17.d)).toEqual(["In 2 days: Non-Tender Deadline (Sat, Dec 19)"]);
    expect(countdown(run("2026-12-17", d17.read).d)).toEqual([]);
    // The 1-day mark on its day, then the day itself missed... nothing is left to tell after the date.
    const d18 = run("2026-12-18", d17.read);
    expect(countdown(d18.d)).toEqual(["Tomorrow: Non-Tender Deadline (Sat, Dec 19)"]);
    expect(countdown(run("2026-12-19", d18.read).d)).toEqual(["Today: Non-Tender Deadline (Sat, Dec 19)"]);
    // A baseline from before the marks were kept: seeded without a push unless the day is a mark itself.
    expect(countdown(run("2026-12-14", base({ calendars: cal })).d)).toEqual([]);
    expect(countdown(run("2026-12-15", { ...base({ calendars: cal }), countdownTold: run("2026-12-14", base({ calendars: cal })).d.countdownTold }).d)).toEqual([]);
    expect(countdown(run("2026-12-16", base({ calendars: cal })).d)).toEqual(["In 3 days: Non-Tender Deadline (Sat, Dec 19)"]);
    // The marks ride through a read whose calendar failed.
    const failed = buildBaseballDesk({ now: new Date("2026-12-14T16:30:00Z"), config, read: base({ readAt: "2026-12-14T16:30:00.000Z", calendars: undefined }), previous: d13.read });
    expect(failed.countdownTold).toEqual(d13.read.countdownTold);
    expect(deskBaseline([{ ...base({ calendars: [] }), countdownTold: {} }, d13.read])!.countdownTold).toEqual({ "2026|Non-Tender Deadline|Sat, Dec 19": 7 });
  });

  it("lists the Slack's tagged posts since the last read, never Kyle's own", () => {
    const slack = [
      { id: "s1", at: "2026-12-12T15:00:00Z", author: "Memphis Redbirds (Justin)", channel: "league-announcements", conversation: "channel", tags: ["deadline"], text: "Non-tenders due Dec 19", mine: false, bot: false },
      { id: "s2", at: "2026-12-12T15:30:00Z", author: "Kyle", conversation: "dm", tags: ["dm"], text: "thanks", mine: true, bot: false },
      { id: "s0", at: "2026-12-10T15:00:00Z", author: "Justin", conversation: "dm", tags: ["dm"], text: "I'll get you added right now.", mine: false, bot: false },
    ];
    const d = buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config, read: base({ readAt: "2026-12-12T16:30:00.000Z" }), previous: base(), slack });
    const lines = d.sections.find((s) => s.id === "slack")!.lines;
    expect(lines[0]).toBe("1 post worth a look since Fri, Dec 11, 8:30 AM:");
    expect(lines[1]).toBe("Sat, Dec 12, 7:00 AM · Memphis Redbirds (Justin) in #league-announcements: Non-tenders due Dec 19");
    expect(d.matters).toEqual([]); // the Slack read pushes its own posts hourly
  });

  it("says which pages it could not read", () => {
    const d = buildBaseballDesk({ now: new Date("2026-12-12T16:30:00Z"), config, read: base({ windows: {}, missed: [{ page: "Draft room", error: "HTTP 500" }] }), previous: base() });
    expect(d.sections.find((s) => s.id === "windows")!.lines).toEqual(["Team control: not read this morning", "Draft room: not read this morning"]);
    expect(d.sections.find((s) => s.id === "reads")!.lines).toContain("Not read: Draft room (HTTP 500)");
    expect(d.matters).toEqual([]);
  });
});

describe("the desk's helpers", () => {
  it("finds the new moves, keeps the log short and names a contract's money", () => {
    const later = move("2026-12-12T15:00:00.000Z", "Trade", "Reno Aces", "x");
    expect(newMoves([later, ...old], old)).toEqual([later]);
    expect(newMoves([later, ...old], undefined)).toEqual([]);
    const many = Array.from({ length: 40 }, (_, i) => move(new Date(Date.UTC(2026, 5, 1) - i * 86_400_000).toISOString(), "Roster Move", "T", `m${i}`));
    expect(keptActivity(many, new Date("2026-12-12T00:00:00Z"))).toHaveLength(30);
    expect(money(217_373_067)).toBe("$217.4M");
    expect(money(780_000)).toBe("$780K");
    expect(money(-18_000_000)).toBe("-$18M");
    expect(calendarDay("Thu, Mar 25", 2027)).toBe("2027-03-25");
    expect(rosterChanges(roster(), undefined)).toEqual([]);
  });

  it("compares a morning with the last read that had each page, so a missed page neither hides news nor repeats it", () => {
    const later = move("2026-12-12T15:00:00.000Z", "Trade", "Reno Aces", "Reno Aces traded A to B");
    const day1 = base();
    const day2 = base({ readAt: "2026-12-12T16:30:00.000Z", activity: undefined, windows: { "team-control": day1.windows!["team-control"]! }, calendars: [], missed: [{ page: "transaction log", error: "HTTP 502" }] });
    const baseline = deskBaseline([day2, day1])!;
    expect(baseline.readAt).toBe(day2.readAt);
    expect(baseline.activity).toBe(day1.activity);
    expect(Object.keys(baseline.windows!).sort()).toEqual(["draft-room", "team-control"]);
    expect(baseline.calendars!.map((c) => c.year)).toEqual([2026, 2027]);
    const d = buildBaseballDesk({ now: new Date("2026-12-13T16:30:00Z"), config, read: base({ readAt: "2026-12-13T16:30:00.000Z", activity: [later, ...old] }), previous: baseline });
    expect(d.matters).toEqual(["Trade: Reno Aces traded A to B"]);
    expect(deskBaseline([])).toBeUndefined();
  });

  it("reads all the rosters on the weekday, or when none were read in 8 days", () => {
    expect(rostersDue(new Date("2026-12-14T17:00:00Z"), config, "2026-12-07T17:00:00Z")).toBe(true); // Monday
    expect(rostersDue(new Date("2026-12-14T17:00:00Z"), config, "2026-12-14T16:00:00Z")).toBe(false); // already today
    expect(rostersDue(new Date("2026-12-15T17:00:00Z"), config, "2026-12-14T17:00:00Z")).toBe(false);
    expect(rostersDue(new Date("2026-12-15T17:00:00Z"), config, undefined)).toBe(true);
    expect(rostersDue(new Date("2026-12-23T17:00:00Z"), config, "2026-12-14T17:00:00Z")).toBe(true);
  });
});
