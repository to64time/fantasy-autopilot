import { describe, expect, it } from "vitest";
import { describeQuestionable, questionableStarters } from "@fa/planner";
import { inactivesFollowUp, isLateCheck } from "../src/lib/inactives";

const TZ = "America/Los_Angeles";
const lock = new Date("2026-12-27T18:00:00.000Z"); // Sunday 10:00 AM PST
const t90 = new Date("2026-12-27T16:30:00.000Z"); // 8:30 AM PST

const slotEligibility = (slot: string, positions: readonly string[]) => (slot === "W/R" ? positions.some((p) => p === "WR" || p === "RB") : positions.includes(slot));

describe("questionableStarters (audit D-01)", () => {
  const starters = [
    { id: "qb", name: "Healthy QB", slot: "QB", expected: 20, status: "", locked: false, kickoff: lock },
    { id: "wr1", name: "Shaky WR", slot: "WR", expected: 11, status: "Q", locked: false, kickoff: lock },
    { id: "rb1", name: "Shaky RB", slot: "W/R", expected: 13, status: "Q", locked: false, kickoff: lock },
    { id: "wr2", name: "Played WR", slot: "WR", expected: 9, status: "Q", locked: true, kickoff: new Date(lock.getTime() - 3 * 86_400_000) },
  ];
  const bench = [
    { id: "b1", name: "Bench WR", expected: 8, locked: false, positions: ["WR"] },
    { id: "b2", name: "Bench RB", expected: 6, locked: false, positions: ["RB"] },
    { id: "b3", name: "Locked WR", expected: 15, locked: true, positions: ["WR"] },
    { id: "b4", name: "Out TE", expected: 0, locked: false, positions: ["TE"] },
  ];

  it("names each unlocked Questionable starter with one bench player each, the more valuable starter first", () => {
    const q = questionableStarters({ starters, bench, slotEligibility });
    expect(q.map((s) => [s.name, s.replacement?.name])).toEqual([["Shaky RB", "Bench WR"], ["Shaky WR", undefined]]);
    expect(describeQuestionable(q)).toEqual([
      "Shaky RB (W/R, 13.0) is Questionable: if he is inactive, start Bench WR (8.0) at W/R",
      "Shaky WR (WR, 11.0) is Questionable and no unlocked bench player can fill WR",
    ]);
  });

  it("lists a Doubtful starter of a lineup Kyle set himself first, and only then (audit D-08)", () => {
    const withD = [...starters, { id: "rb2", name: "Doubtful RB", slot: "RB", expected: 0.6, status: "D", locked: false, kickoff: lock }];
    expect(questionableStarters({ starters: withD, bench, slotEligibility }).map((s) => s.name)).toEqual(["Shaky RB", "Shaky WR"]);
    const q = questionableStarters({ starters: withD, bench, slotEligibility: (slot, positions) => slot === "RB" ? positions.includes("RB") : slotEligibility(slot, positions), doubtfulToo: true });
    expect(q.map((s) => [s.name, s.tag, s.replacement?.name])).toEqual([["Doubtful RB", "D", "Bench RB"], ["Shaky RB", undefined, "Bench WR"], ["Shaky WR", undefined, undefined]]);
    expect(describeQuestionable(q)[0]).toBe("Doubtful RB (RB) is Doubtful and still starts in the lineup you set: Bench RB (6.0) can take RB. Nothing is changed unless you change it");
  });

  it("is empty when no starter is Questionable", () => {
    expect(questionableStarters({ starters: starters.filter((s) => s.status !== "Q"), bench, slotEligibility })).toEqual([]);
  });
});

describe("inactivesFollowUp (audit D-01)", () => {
  const questionable = [
    { id: "wr1", name: "Shaky WR", slot: "WR", expected: 11, kickoff: lock, replacement: { id: "b1", name: "Bench WR", expected: 8 } },
    { id: "rb9", name: "Later RB", slot: "RB", expected: 12, kickoff: new Date(lock.getTime() + 3 * 3_600_000) },
  ];
  const base = { reason: "T-90 BUF@NE, DAL@NYG", lockAt: lock.toISOString(), now: t90, tz: TZ, leagueId: "hypeseason", questionable, cloudRead: true };

  it("books a read and a plan run 50 minutes before the kickoff for this slot's Questionable starters only", () => {
    const f = inactivesFollowUp(base)!;
    expect(f.players.map((p) => p.name)).toEqual(["Shaky WR"]);
    expect(f.plan).toEqual({ at: new Date("2026-12-27T17:10:00.000Z"), reason: "Inactives check BUF@NE, DAL@NYG", idempotencyKey: "hypeseason|inactives-check|2026-12-27T18:00:00.000Z" });
    expect(f.read?.at).toEqual(new Date("2026-12-27T16:55:00.000Z"));
    expect(f.push.title).toBe("Questionable starter before BUF@NE, DAL@NYG: Shaky WR");
    expect(f.push.body).toContain("if he is inactive, start Bench WR (8.0) at WR");
    expect(f.push.body).toContain("the plan runs once more at 9:10 AM");
    expect(f.push.body).toContain("The kickoff is 10:00 AM.");
  });

  it("books nothing without the cloud read, and says to check by hand", () => {
    const f = inactivesFollowUp({ ...base, cloudRead: false })!;
    expect(f.plan).toBeUndefined();
    expect(f.read).toBeUndefined();
    expect(f.push.body).toContain("no further read of Yahoo is booked before the 10:00 AM kickoff (the cloud browser is off): check him on Yahoo yourself.");
  });

  it("says so when the booking failed", () => {
    const f = inactivesFollowUp({ ...base, bookingFailed: true })!;
    expect(f.plan).toBeUndefined();
    expect(f.push.body).toContain("(it could not be booked)");
  });

  it("books nothing when a late T-90 leaves less than a minute before the follow-up", () => {
    const f = inactivesFollowUp({ ...base, now: new Date("2026-12-27T17:09:30.000Z") })!;
    expect(f.plan).toBeUndefined();
    expect(f.push.title).toContain("Shaky WR");
  });

  it("does nothing for other runs, a slot with no Questionable starter, or a kickoff already past", () => {
    expect(inactivesFollowUp({ ...base, reason: "Sunday 8:30 plan" })).toBeUndefined();
    expect(inactivesFollowUp({ ...base, reason: "Inactives check BUF@NE, DAL@NYG" })).toBeUndefined();
    expect(inactivesFollowUp({ ...base, lockAt: undefined })).toBeUndefined();
    expect(inactivesFollowUp({ ...base, questionable: questionable.slice(1) })).toBeUndefined();
    expect(inactivesFollowUp({ ...base, now: new Date(lock.getTime() + 1) })).toBeUndefined();
  });

  it("treats the follow-up as a late check: it alerts only on a new move", () => {
    expect(isLateCheck("T-90 BUF@NE")).toBe(true);
    expect(isLateCheck("Inactives check BUF@NE")).toBe(true);
    expect(isLateCheck("Sunday 8:30 plan")).toBe(false);
    expect(isLateCheck("Game day 8:30 plan")).toBe(false);
  });
});
