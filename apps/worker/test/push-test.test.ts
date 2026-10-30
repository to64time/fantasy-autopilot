import { verifyApproval } from "@fa/notify";
import { describe, expect, it } from "vitest";
import { TEST_BUTTON_VALUE, testPushMessage } from "../src/lib/push-test";

describe("the hand-started test push", () => {
  const m = testPushMessage("topic-1", new Date("2026-10-30T02:30:00Z"));

  it("goes to ntfy and Slack, with the time in Pacific", () => {
    expect(m.ntfy.topic).toBe("topic-1");
    expect(m.ntfy.actions).toBeUndefined();
    expect(m.ntfy.body).toContain("Thu 7:30 PM PT");
    expect(m.slack?.text).toContain("Test push from Fantasy Autopilot");
  });

  it("carries one Slack button whose value can never approve anything", () => {
    const actions = (m.slack?.blocks as Array<{ type: string; elements?: Array<{ value: string }> }>).find((b) => b.type === "actions");
    expect(actions?.elements?.map((e) => e.value)).toEqual([TEST_BUTTON_VALUE]);
    // The interact route reads the token after "/a/" (or the whole value) and stops at a refused token, before the ledger.
    const token = TEST_BUTTON_VALUE.split("/a/")[1] ?? TEST_BUTTON_VALUE;
    expect(verifyApproval("any-secret", token)).toEqual({ ok: false, reason: "malformed" });
  });
});
