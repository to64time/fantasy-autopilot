/** A summer date announced on Slack (build F, Dec 5 2026): which posts date a step of the summer plan, and the push. */
import { describe, expect, it } from "vitest";
import type { TalkPost } from "../src/nba/league-talk";
import { summerDateOf, summerDatePushes, summerYear } from "../src/nba/summer-dates";
import type { SummerPlan } from "../src/nba/summer-plan";

const post = (text: string, over: Partial<TalkPost> = {}): TalkPost => ({
  id: `p:${text.length}`, at: "2026-12-05T18:00:00.000Z", channel: { id: "C1", name: "league-announcements", kind: "channel" }, kind: "announcement",
  author: "Memphis Grizzlies (Tony)", teamId: "mem", teamName: "Memphis Grizzlies", mine: false, text,
  shopping: [], wants: [], mentions: [], needs: [], offers: [], openToAll: false, unmatched: [], ...over,
} as TalkPost);

const step = (id: SummerPlan["steps"][number]["id"], title: string, room: number, items = 1) => ({ id, title, when: "", items: Array.from({ length: items }, () => ({ text: "x", change: 0 })), payroll: [150e6, 150e6], room: [room, room + 11e6] });
const plan: Pick<SummerPlan, "steps" | "growth"> = {
  growth: [0, 0.07],
  steps: [step("options", "Options and qualifying offers", -40e6), step("renounce", "Renounce on WordPress", 40.27e6, 4), step("room", "Use the room, best first", 12e6, 2), step("resign-last", "Re-sign last: Bird rights over the cap", -2e6), step("picks", "Sign the draft picks", -5e6), step("rest", "What is left", -5e6)],
};

describe("which posts date a summer step", () => {
  it("needs a step word and a date in the league's channels", () => {
    expect(summerDateOf(post("Free agency opens July 1st at noon ET."))).toEqual({ steps: [{ step: "room", label: "free agency" }], date: "July 1st" });
    expect(summerDateOf(post("QOs are due 6/28; renounce any cap holds by 6/30.", { kind: "general" }))!.steps.map((s) => s.step)).toEqual(["options", "renounce"]);
    expect(summerDateOf(post("The rookie draft is Jun. 25 and the lottery Jun 1", { kind: "other", channel: { id: "C2", name: "questions-or-commish-help", kind: "channel" } }))!).toEqual({ steps: [{ step: "picks", label: "the rookie draft" }], date: "Jun. 25" });
    expect(summerDateOf(post("Team options and re-signings: decide by 07/05/2027."))!.steps.map((s) => s.step)).toEqual(["options", "resign-last"]);
    expect(summerDateOf(post("Sign-and-trades open July 6 (S&Ts need a commish)."))).toEqual({ steps: [{ step: "sign-and-trade", label: "sign-and-trades" }], date: "July 6" });
    // No date, or no step word, or a 50/50 that is no date: nothing.
    expect(summerDateOf(post("Free agency opens soon."))).toBeUndefined();
    expect(summerDateOf(post("The trade deadline is Jan 15."))).toBeUndefined();
    expect(summerDateOf(post("It's a 50/50 call whether we renounce."))).toBeUndefined();
    expect(summerDateOf(post("Selling draft picks, offers by Dec 20"))).toBeUndefined();
    // "qo" in lower case is no QO (case-sensitive), "may" alone no month.
    expect(summerDateOf(post("we may 2x the quota, qo whatever, Dec 9"))).toBeUndefined();
  });

  it("never reads a DM, the trade block, the agents, the feeds or Kyle's own post", () => {
    const t = "Free agency opens July 1.";
    for (const kind of ["dm", "trade-block", "agent", "deal", "news", "transaction", "g-league-move"] as const) expect(summerDateOf(post(t, { kind }))).toBeUndefined();
    expect(summerDateOf(post(t, { mine: true }))).toBeUndefined();
  });

  it("the summer is the coming one", () => {
    expect(summerYear("2026-12-05")).toBe(2027);
    expect(summerYear("2027-06-30")).toBe(2027);
    expect(summerYear("2027-07-01")).toBe(2028);
  });
});

describe("the push", () => {
  it("names the step of the plan and the room after it, once per post, to the Cap tab", () => {
    const [p, q] = summerDatePushes([post("QOs are due 6/28; renounce any cap holds by 6/30."), post("Trade deadline Jan 15")], { year: 2027, plan });
    expect(q).toBeUndefined();
    expect(p!.title).toBe("Summer 2027: a date for options and qualifying offers (6/28)");
    expect(p!.path).toBe("/l/hawks/cap#summer");
    expect(p!.teamId).toBe("mem");
    expect(p!.body).toContain('"QOs are due 6/28; renounce any cap holds by 6/30." (Memphis Grizzlies in #league-announcements)');
    expect(p!.body).toContain(`Step 1 of your summer plan, "Options and qualifying offers": 1 item, $40.0M over the cap after it on this season's lines.`);
    expect(p!.body).toContain('Step 2 of your summer plan, "Renounce on WordPress": 4 items, $40.3M room after it');
    expect(p!.body).toContain("Nothing is posted or moved");
  });

  it("re-signings date either re-sign step; without the plan, the date alone", () => {
    const [p] = summerDatePushes([post("Re-signings open 7/2")], { year: 2027, plan });
    expect(p!.body).toContain('Step 4 of your summer plan, "Re-sign last: Bird rights over the cap"');
    const [bare] = summerDatePushes([post("Re-signings open 7/2")], { year: 2027 });
    expect(bare!.body).not.toContain("Step");
    expect(bare!.body).toContain("The date in it: 7/2.");
    const [none] = summerDatePushes([post("Free agency opens 7/1")], { year: 2027, plan: { ...plan, steps: plan.steps.filter((s) => s.id !== "room") } });
    expect(none!.body).toContain("Your summer plan has nothing for free agency yet.");
  });
});
