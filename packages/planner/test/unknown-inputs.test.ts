/**
 * Inputs the plan cannot read are said, never passed over (audit R-27, R-28): an injury status word the parser does
 * not know, and a game the schedule has not timed.
 */
import { describe, expect, it } from "vitest";
import type { InjuryRow, TeamGameView } from "@fa/ingest";
import { lastCompletedWeek, planWeek } from "../src/index";
import { regressionInput, regressionNumbers } from "./regression-input";

const inj = (gsisId: string, name: string, extra: Partial<InjuryRow>): InjuryRow => ({ season: 2026, week: 6, gsisId, team: "DET", position: "RB", name, status: "", practice: "unknown", ...extra });

describe("an injury status word the parser does not know", () => {
  it("is named in the plan's notes for a rostered player, and changes no number", () => {
    const base = regressionInput();
    const withWord = { ...base, injuries: [inj("rb1", "Jahmyr Gibbs", { statusUnknown: "Probable" }), inj("nobody", "Free Agent", { statusUnknown: "Probable" })] };
    const plan = planWeek(withWord);
    expect(plan.notes).toContain('Injury status not recognised, read as no tag (check by hand, as you would a Questionable): Jahmyr Gibbs "Probable".');
    expect(planWeek(base).notes.some((n) => /not recognised/.test(n))).toBe(false);
    // The model's reading is untouched: the same numbers as with no injury row at all.
    expect(regressionNumbers(withWord)).toEqual(regressionNumbers(base));
  });
});

describe("a game the schedule has not timed", () => {
  it("is never locked by a guessed kickoff, and its week is not counted as completed", () => {
    const base = regressionInput();
    const teamGames = new Map<string, TeamGameView>(base.teamGames);
    const det = teamGames.get("2026|6|DET")!;
    const { kickoff: _k, ...untimed } = det;
    teamGames.set("2026|6|DET", untimed);
    const plan = planWeek({ ...base, teamGames, now: new Date("2026-10-20T12:00:00Z") });
    expect(plan.forecasts.rb1).toMatchObject({ locked: false, onBye: false });
    expect(plan.forecasts.rb1!.kickoff).toBeUndefined();
    // Every other week-6 game has kicked off by Oct 20; the untimed one keeps the week open.
    expect(lastCompletedWeek(base.teamGames, 2026, new Date("2026-10-20T12:00:00Z"))?.week).toBe(6);
    expect(lastCompletedWeek(teamGames, 2026, new Date("2026-10-20T12:00:00Z"))?.week).not.toBe(6);
  });
});
