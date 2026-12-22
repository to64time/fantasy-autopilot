import { describe, expect, it } from "vitest";
import type { OfferRow } from "@fa/planner";
import { deadlinePiece, deadlinePlanConfig, offerState } from "../src/lib/hawks-deadline";

const row = (teamId: string, status: OfferRow["status"], move: OfferRow["move"], lastAt: string, give: string[]): OfferRow =>
  ({
    thread: { key: teamId, teamId, teamName: teamId, channel: { id: "D1", kind: "dm" }, offers: [{ id: "o", at: lastAt, by: "me" }], last: { id: "o", at: lastAt, by: move === "them" ? "me" : "them", text: "" } },
    offer: { versions: [{ give: give.map((_, i) => `p${i}`), givePicks: [], giveNames: give, get: [], getPicks: [], getNames: [] }] },
    by: "me",
    status,
    move,
    conflicts: [],
  }) as unknown as OfferRow;

describe("the deadline board's reading of the open offers", () => {
  const now = new Date("2026-12-10T20:00:00Z");
  it("a fresh unanswered offer and one Kyle owes an answer keep the team and his players busy; an old silent one frees them", () => {
    const s = offerState([row("den", "open", "them", "2026-12-09T20:00:00Z", ["Precious Achiuwa"]), row("min", "open", "me", "2026-12-01T20:00:00Z", ["Kyle Kuzma"]), row("tor", "open", "them", "2026-12-05T20:00:00Z", ["Gary Trent"])], now);
    expect([...s.busyTeams].sort()).toEqual(["den", "min"]);
    expect([...s.inTalks].sort()).toEqual(["kyle kuzma", "precious achiuwa"]);
  });
  it("a dead conversation marks that team for those players", () => {
    expect([...offerState([row("lal", "dead", "them", "2026-12-04T20:00:00Z", ["Precious Achiuwa"])], now).dead]).toEqual(["lal|precious achiuwa"]);
  });
  it("the committed plan loads", () => {
    expect(deadlinePlanConfig().sell[0]!.name).toBe("Precious Achiuwa");
  });
  it("a target may name a protected pick or a swap as the ideas write them: checked as the term, never as the plain pick", () => {
    expect(deadlinePiece("2028 1st (PHI) top-5 protected, else 2029 1st (PHI)")).toEqual({
      id: "pick:2028|1|PHI~top5~else:2029|1|PHI",
      name: "2028 1st (PHI) top-5 protected, else 2029 1st (PHI)",
      kind: "pick",
      pick: { year: 2028, round: 1, from: "PHI" },
      terms: { kind: "protected", pick: { year: 2028, round: 1, from: "PHI" }, top: 5, else: { kind: "pick", pick: { year: 2029, round: 1, from: "PHI" } } },
    });
    expect(deadlinePiece("2028 1st swap (better of PHI and ATL)")).toMatchObject({ id: "pick:2028|1|PHI~swap:ATL", terms: { kind: "swap" } });
    expect(deadlinePiece("2031 1st (MIN)")).toEqual({ id: "pick:2031|1|MIN", name: "2031 1st (MIN)", kind: "pick", pick: { year: 2031, round: 1, from: "MIN" } });
    expect(deadlinePiece("Jerami Grant")).toMatchObject({ kind: "player" });
  });
});
