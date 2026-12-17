/**
 * The pickups' pitcher pricing (audit P-11): only a free agent FODS lists at SP, with a start rate, near the weakest
 * active starter is priced against the slots; the rest are answered at once or left to the reliever rule.
 */
import { describe, expect, it } from "vitest";
import type { DayRate, DayRates, LineupPage, LineupPageRow } from "@fa/planner/mlb-lineup";
import type { PickupCandidate } from "@fa/planner/mlb-pickups";
import { pitcherGainFor } from "../src/lib/gwinnett-pitching";

const row = (id: string, name: string, options: string[], slot: string): LineupPageRow => ({ id, name, positions: options.filter((o) => o === "SP" || o === "RP"), slot, options, locked: false, il: false, minors: false, sent: false });
const sp = (name: string, pts: number, id?: string): DayRate => ({ name, ...(id ? { fodsId: id } : {}), role: "SP", eligible: ["SP"], pts, sp: { perStart: pts / 30 } });
const rp = (name: string, pts: number, id?: string): DayRate => ({ name, ...(id ? { fodsId: id } : {}), role: "RP", eligible: ["RP"], pts, rp: { perApp: pts / 60, appRate: 0.4 } });

const mine = [sp("Ace One", 420, "a1"), sp("Mid Two", 300, "a2"), sp("Back Three", 200, "a3"), rp("Closer", 180, "r1")];
const page: LineupPage = { teamId: "t", date: "2027-04-02", caps: { SP: 2, RP: 4 }, rows: [row("a1", "Ace One", ["SP", "BENCH"], "SP"), row("a2", "Mid Two", ["SP", "BENCH"], "SP"), row("a3", "Back Three", ["SP", "BENCH"], "BENCH"), row("r1", "Closer", ["RP", "BENCH"], "RP")] };
const rates: DayRates = { version: "t", source: "t", byFods: new Map(mine.map((r) => [r.fodsId!, r])), byMlbam: new Map(), byName: new Map() };
const fa = (rate: DayRate, id: string): PickupCandidate => ({ name: rate.name, fodsId: id, rate, source: "fa" });
const input = { page, rates, spCap: 2, rpCap: 4, daysLeft: 150, spMax: 6 };

describe("the pickups' pitcher pricing (audit P-11)", () => {
  it("prices only a starter the plan could use, once each", () => {
    const gain = pitcherGainFor(input);
    // A reliever, and a pitcher with no start rate: the pickups' own reliever rule values them.
    expect(gain(fa(rp("Some Reliever", 150), "f1"))).toBeUndefined();
    expect(gain(fa({ name: "Swingman", role: "RP", eligible: ["SP", "RP"], pts: 150, rp: { perApp: 2, appRate: 0.3 } }, "f2"))).toBeUndefined();
    expect(gain.priced()).toBe(0);
    // A starter well under the weakest active starter (200 pts): answered at once, never priced against the slots.
    const weak = gain(fa(sp("Fringe Arm", 120), "f3"))!;
    expect(weak.gain).toBe(0);
    expect(weak.why).toMatch(/well under Gwinnett's weakest active starter/);
    expect(gain.priced()).toBe(0);
    // A starter the slots could use is priced, and the answer is kept.
    const good = gain(fa(sp("Real Starter", 380), "f4"))!;
    expect(good.gain).toBeGreaterThan(0);
    expect(gain.priced()).toBe(1);
    expect(gain(fa(sp("Real Starter", 380), "f4"))).toBe(good);
    expect(gain.priced()).toBe(1);
  });

  it("names what the prices were made on, so prices made before the browser stand only on the same pitchers", () => {
    const a = pitcherGainFor(input).signature;
    expect(pitcherGainFor({ ...input, page: { ...page, rows: [...page.rows] } }).signature).toBe(a);
    expect(pitcherGainFor({ ...input, page: { ...page, rows: page.rows.slice(0, 3) } }).signature).not.toBe(a);
    expect(pitcherGainFor({ ...input, daysLeft: 149 }).signature).not.toBe(a);
  });
});
