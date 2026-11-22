import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseStandings } from "@fa/connector-fantrax";
import { HAWKS_ALIGNMENT, type RaceTeam, conferenceRace, gamesBehind, parseAlignment, raceWindow } from "../src/nba/race";

const HAWKS = "ey8ec4urmo1jpsti";

// Fantrax's standings of Nov 20 2026 (the nightly league map, production): name, Fantrax id, wins (35 games), points for.
const NOV_20 = `New Orleans Pelicans|r0rf6p3bmo1jpstj|32|5911.25;Memphis Grizzlies|w5swaj3gmo1jpstj|30|5743;Los Angeles Clippers|83t7atzdmo1jpstj|27|5602.75;New York Knicks|ntqrpbj7mo1jpstj|25|5221.25;San Antonio Spurs|pfs3odd6mo1jpstj|25|5299;Boston Celtics|n506h542mo1jpstj|24|4734.75;Orlando Magic|nc9617e5mo1jpsti|24|5409.75;Philadelphia 76ers|jm9endj9mo1jpstj|24|5167.5;Washington Wizards|wl5cs2g9mo1jpstj|23|5118;Denver Nuggets|n8oc3tr2mo1jpstj|21|5203.75;Phoenix Suns|zq9qshezmo1jpstj|20|4874.75;Minnesota Timberwolves|el70y9qdmo1jpstj|20|4966.75;Golden State Warriors|o7bgp8f3mo1jpstj|19|4386;Toronto Raptors|ajywxgydmo1jpstj|19|4140;Los Angeles Lakers|moll1pqfmo1jpstj|19|4195.25;Dallas Mavericks|xi63kixomo1jpstj|18|4321.75;Milwaukee Bucks|arndseb2mo1jpsti|18|4125;Indiana Pacers|81imbx1nmo1jpstj|16|4679.25;Portland Trail Blazers|o2w0x90tmo1jpsti|14|3832.5;Sacramento Kings|n4w6rz9kmo1jpstj|14|3933;Detroit Pistons|vahjirtkmo1jpstj|13|3757.25;Miami Heat|5plpm1skmo1jpstj|12|3237;Oklahoma City Thunder|7mrroyt3mo1jpsti|11|3294.5;Utah Jazz|qdkzaiycmo1jpstj|10|3173.5;Chicago Bulls|4cdfwzztmo1jpsti|10|2806.25;Houston Rockets|chbdztyimo1jpstj|10|2930;Atlanta Hawks|ey8ec4urmo1jpsti|10|3156;Brooklyn Nets|swa0oyyamo1jpsti|10|3041;Cleveland Cavaliers|z76sg6tsmo1jpsti|4|2408.25;Charlotte Hornets|xrzweflomo1jpstj|3|2558.5`;
const standings: RaceTeam[] = NOV_20.split(";").map((r) => {
  const [name, teamId, w, pf] = r.split("|") as [string, string, string, string];
  return { name, teamId, wins: Number(w), losses: 35 - Number(w), ties: 0, pointsFor: Number(pf) };
});

describe("the league's alignment (leagues/hawks/alignment.json)", () => {
  it("is 2 conferences of 3 divisions of 5, and every team is a Fantrax team of the same name", () => {
    const captured = JSON.parse(readFileSync(new URL("../../../fixtures/hawks/fantrax/standings-2026-10-21.json", import.meta.url), "utf8"));
    const fantrax = new Map(parseStandings(captured.responses?.[0]?.data ?? captured).map((r) => [r.teamId, r.name]));
    const teams = HAWKS_ALIGNMENT.conferences.flatMap((c) => c.divisions.flatMap((d) => d.teams));
    expect(teams).toHaveLength(30);
    for (const t of teams) expect(fantrax.get(t.id)).toBe(t.name);
    const east = HAWKS_ALIGNMENT.conferences.find((c) => c.name === "East")!;
    expect(east.divisions.map((d) => d.name)).toEqual(["Atlantic", "Central", "Southeast"]);
    expect(east.divisions[2]!.teams.some((t) => t.id === HAWKS)).toBe(true);
  });

  it("refuses a malformed alignment rather than guessing", () => {
    expect(() => parseAlignment({ conferences: [] })).toThrow(/two conferences/);
    const twice = structuredClone(HAWKS_ALIGNMENT);
    twice.conferences[1]!.divisions[0]!.teams[0] = { ...twice.conferences[0]!.divisions[0]!.teams[0]! };
    expect(() => parseAlignment(twice)).toThrow(/appears twice/);
  });
});

describe("the East race on Nov 20 2026", () => {
  const race = conferenceRace(standings, HAWKS)!;

  it("seeds the conference by record, the division leader first on a tie, then points scored", () => {
    expect(race.conference).toBe("East");
    expect(race.missing).toEqual([]);
    expect(race.rows.map((r) => `${r.seed} ${r.name}`)).toEqual([
      "1 New York Knicks",
      "2 Orlando Magic", // 24-11 with the Celtics and the 76ers: Orlando leads the Southeast
      "3 Philadelphia 76ers", // then points scored (5167.5 against Boston's 4734.75), provisional
      "4 Boston Celtics",
      "5 Washington Wizards",
      "6 Toronto Raptors",
      "7 Milwaukee Bucks",
      "8 Indiana Pacers",
      "9 Detroit Pistons",
      "10 Miami Heat",
      "11 Atlanta Hawks",
      "12 Brooklyn Nets",
      "13 Chicago Bulls",
      "14 Cleveland Cavaliers",
      "15 Charlotte Hornets",
    ]);
    const by = (name: string) => race.rows.find((r) => r.name === name)!;
    expect(by("Orlando Magic").provisional).toBe(false);
    expect(by("Orlando Magic").divisionLeader).toBe(true);
    expect(by("Philadelphia 76ers").provisional).toBe(true);
    expect(by("Boston Celtics").provisional).toBe(true);
    expect(by("Atlanta Hawks").provisional).toBe(true);
    expect(by("Milwaukee Bucks").divisionLeader).toBe(true); // 18-17 leads the Central
    expect(race.rows.map((r) => r.zone).join(",")).toBe([...Array(6).fill("playoff"), ...Array(4).fill("play-in"), ...Array(5).fill("lottery")].join(","));
  });

  it("counts the Hawks' games back of the 6th and the 10th seeds", () => {
    expect(race.mine?.seed).toBe(11);
    expect(race.behindSixth).toBe(9); // Toronto 19-16
    expect(race.behindTenth).toBe(2); // Miami 12-23
    expect(race.aheadOfSeventh).toBeUndefined();
    expect(race.mine?.gamesBack).toBe(15); // New York 25-10
  });

  it("puts the Hawks on the lottery line: tied for the 3rd-worst record with four teams, the tie unsettled", () => {
    expect(race.lottery).toEqual({
      place: 3,
      tiedWith: expect.arrayContaining(["Brooklyn Nets", "Chicago Bulls", "Utah Jazz", "Houston Rockets"]),
      tier: "on-the-line",
      words: expect.stringContaining("the CBA does not say how that tie is broken"),
    });
    expect(race.lottery?.tiedWith).toHaveLength(4);
  });

  it("shows the lines and my neighbours on a phone", () => {
    expect(raceWindow(race).map((r) => r.seed)).toEqual([1, 6, 7, 10, 11, 12]);
  });
});

describe("the race's counting", () => {
  it("games behind is half the swing in wins and losses", () => {
    const t = (wins: number, losses: number): RaceTeam => ({ teamId: `${wins}-${losses}`, name: "", wins, losses, ties: 0, pointsFor: 0 });
    expect(gamesBehind(t(12, 23), t(10, 25))).toBe(2);
    expect(gamesBehind(t(10, 25), t(12, 23))).toBe(-2);
    expect(gamesBehind(t(10, 24), t(10, 25))).toBe(0.5);
  });

  it("a team in the top six counts its lead on the 7th; a lottery team clear of the line gets 3 balls", () => {
    const moved = standings.map((s) => (s.teamId === HAWKS ? { ...s, wins: 22, losses: 13 } : s));
    const up = conferenceRace(moved, HAWKS)!;
    expect(up.mine?.zone).toBe("playoff");
    expect(up.aheadOfSeventh).toBeGreaterThan(0);
    expect(up.lottery).toBeUndefined();
    const down = conferenceRace(
      standings.map((s) => (s.teamId === HAWKS ? { ...s, wins: 11, losses: 24 } : s)),
      HAWKS,
    )!;
    expect(down.lottery?.tier).toBe("three-balls");
    const worst = conferenceRace(
      standings.map((s) => (s.teamId === HAWKS ? { ...s, wins: 2, losses: 33 } : s)),
      HAWKS,
    )!;
    expect(worst.lottery).toMatchObject({ place: 1, tier: "relegated", tiedWith: [] });
  });

  it("names a team missing from the standings instead of seeding around it silently", () => {
    const race = conferenceRace(standings.filter((s) => s.name !== "Miami Heat"), HAWKS)!;
    expect(race.missing).toEqual(["Miami Heat"]);
    expect(race.mine?.seed).toBe(10);
  });
});
