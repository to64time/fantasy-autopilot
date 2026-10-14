import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { composeAlert, ntfyRequest, signApproval, tokenActionIds, verifyApproval, verifySlackSignature } from "../src/index";

describe("approval tokens", () => {
  const secret = "s3cret";
  it("round-trips and refuses tampering, wrong secrets and expiry", () => {
    const t = { actionId: "act-1", decision: "approve" as const, expiresAt: Date.parse("2026-10-18T16:00:00Z") };
    const tok = signApproval(secret, t);
    expect(verifyApproval(secret, tok, new Date("2026-10-18T15:00:00Z"))).toEqual({ ok: true, token: t });
    expect(verifyApproval(secret, tok, new Date("2026-10-18T16:00:01Z"))).toEqual({ ok: false, reason: "expired" });
    expect(verifyApproval("other", tok, new Date("2026-10-18T15:00:00Z"))).toEqual({ ok: false, reason: "bad-signature" });
    const [body, mac] = tok.split(".");
    const forged = `${Buffer.from(JSON.stringify({ a: "act-2", d: "approve", e: t.expiresAt })).toString("base64url")}.${mac}`;
    expect(verifyApproval(secret, forged).ok).toBe(false);
    expect(verifyApproval(secret, `${body}`).ok).toBe(false);
    expect(verifyApproval(secret, "nonsense.x").ok).toBe(false);
  });
});

describe("approval tokens covering several moves", () => {
  const exp = new Date("2026-10-18T16:00:00Z").getTime();
  it("carry every action id, the first one first, without duplicates, and verify back to the same list", () => {
    const tok = signApproval("k", { actionId: "a1", actionIds: ["a2", "a1", "a3"], decision: "done", expiresAt: exp });
    const v = verifyApproval("k", tok, new Date(exp - 1000));
    expect(v.ok && tokenActionIds(v.token)).toEqual(["a1", "a2", "a3"]);
    expect(v.ok && v.token.actionIds).toEqual(["a1", "a2", "a3"]);
    const single = verifyApproval("k", signApproval("k", { actionId: "a1", decision: "reject", expiresAt: exp }), new Date(exp - 1000));
    expect(single.ok && tokenActionIds(single.token)).toEqual(["a1"]);
    expect(single.ok && single.token.actionIds).toBeUndefined();
    // A single-action token is byte-identical to what the one-id format produced: old links keep working.
    expect(signApproval("k", { actionId: "a1", actionIds: ["a1"], decision: "reject", expiresAt: exp })).toBe(signApproval("k", { actionId: "a1", decision: "reject", expiresAt: exp }));
  });
  it("refuses a sibling list that is not a list of strings", () => {
    const body = Buffer.from(JSON.stringify({ a: "a1", d: "done", e: exp, s: [1] })).toString("base64url");
    const mac = createHmac("sha256", "k").update(body).digest("base64url");
    expect(verifyApproval("k", `${body}.${mac}`, new Date(exp - 1000))).toEqual({ ok: false, reason: "malformed" });
  });
  it("composeAlert signs every button with the full list", () => {
    const a = composeAlert({ title: "t", body: "b", actionId: "a1", actionIds: ["a1", "a2"], mode: "manual", approvalBaseUrl: "https://fa.example", secret: "k", expiresAt: new Date(exp), ntfyTopic: "x" });
    for (const btn of a.ntfy.actions!.filter((x) => x.kind === "http")) {
      const v = verifyApproval("k", btn.url.split("/a/")[1]!, new Date(exp - 1000));
      expect(v.ok && tokenActionIds(v.token)).toEqual(["a1", "a2"]);
    }
  });
});

describe("ntfy", () => {
  it("builds the JSON publish request with at most three buttons", () => {
    const { url, init } = ntfyRequest("https://ntfy.sh/", { topic: "t", title: "Hi", body: "b", actions: [{ label: "A", url: "https://x/1", kind: "http" }, { label: "V", url: "https://y", kind: "view" }] });
    expect(url).toBe("https://ntfy.sh");
    const payload = JSON.parse(init.body as string);
    expect(payload.actions[0]).toMatchObject({ action: "http", method: "POST", clear: true });
    expect(payload.actions[1]).toMatchObject({ action: "view", url: "https://y" });
    expect(() => ntfyRequest("https://ntfy.sh", { topic: "t", title: "x", body: "y", actions: new Array(4).fill({ label: "a", url: "u", kind: "view" }) })).toThrow(/3 actions/);
  });
});

describe("slack", () => {
  it("verifies request signatures within five minutes", () => {
    const secret = "slack-secret";
    const body = "payload=%7B%7D";
    const ts = String(Math.floor(Date.parse("2026-10-18T15:00:00Z") / 1000));
    const sig = `v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`;
    expect(verifySlackSignature(secret, ts, body, sig, new Date("2026-10-18T15:01:00Z"))).toBe(true);
    expect(verifySlackSignature(secret, ts, body, sig, new Date("2026-10-18T15:10:00Z"))).toBe(false);
    expect(verifySlackSignature(secret, ts, body + "x", sig, new Date("2026-10-18T15:01:00Z"))).toBe(false);
  });
});

describe("composeAlert", () => {
  const base = { title: "Week 6 lineup", body: "QB Allen...", approvalBaseUrl: "https://fa.example", secret: "k", expiresAt: new Date("2026-10-18T16:00:00Z"), ntfyTopic: "topic" };
  it("manual platforms get Open/Done/Skip; executing platforms get Approve/Reject", () => {
    const manual = composeAlert({ ...base, actionId: "a1", mode: "manual", platformUrl: "https://football.fantasysports.yahoo.com/f1/751011/6" });
    expect(manual.ntfy.actions!.map((a) => a.label)).toEqual(["Open Yahoo", "Done", "Skip"]);
    const done = manual.ntfy.actions![1]!.url.split("/a/")[1]!;
    expect(verifyApproval("k", done, new Date("2026-10-18T15:00:00Z"))).toMatchObject({ ok: true, token: { actionId: "a1", decision: "done" } });
    const approve = composeAlert({ ...base, actionId: "a2", mode: "approve" });
    expect(approve.ntfy.actions!.map((a) => a.label)).toEqual(["Approve", "Reject"]);
    expect((approve.slack.blocks[2] as { elements: unknown[] }).elements).toHaveLength(2);
    const info = composeAlert({ ...base, mode: "info" });
    expect(info.ntfy.actions).toEqual([]);
  });
});
