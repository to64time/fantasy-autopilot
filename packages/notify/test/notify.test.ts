import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ApprovalSecretError, PUSH_TIMEOUT_MS, PushFailedError, SLACK_BUTTON_VALUE_MAX, approvalSecretProblem, composeAlert, ntfyOn, ntfyRequest, postSlackMessage, sendNtfy, sendPush, signApproval, tokenActionIds, verifyApproval, verifySlackSignature } from "../src/index";

/** A signing key (an empty or blank one is refused, audit BUG-040). */
const K = "k-approval-test-key";

describe("approval tokens", () => {
  const secret = "s3cret-approval-key";
  it("round-trips and refuses tampering, wrong secrets and expiry", () => {
    const t = { actionId: "act-1", decision: "approve" as const, expiresAt: Date.parse("2026-10-18T16:00:00Z") };
    const tok = signApproval(secret, t);
    expect(verifyApproval(secret, tok, new Date("2026-10-18T15:00:00Z"))).toEqual({ ok: true, token: t });
    expect(verifyApproval(secret, tok, new Date("2026-10-18T16:00:01Z"))).toEqual({ ok: false, reason: "expired" });
    expect(verifyApproval("another-approval-key", tok, new Date("2026-10-18T15:00:00Z"))).toEqual({ ok: false, reason: "bad-signature" });
    const [body, mac] = tok.split(".");
    const forged = `${Buffer.from(JSON.stringify({ a: "act-2", d: "approve", e: t.expiresAt })).toString("base64url")}.${mac}`;
    expect(verifyApproval(secret, forged).ok).toBe(false);
    expect(verifyApproval(secret, `${body}`).ok).toBe(false);
    expect(verifyApproval(secret, "nonsense.x").ok).toBe(false);
  });

  it("refuses to sign or verify with an empty or blank key, so an unset APPROVAL_SECRET fails closed (audit BUG-040)", () => {
    const t = { actionId: "act-1", decision: "approve" as const, expiresAt: Date.now() + 60_000 };
    // A token minted with an empty key, as anyone could while the site had no secret.
    const body = Buffer.from(JSON.stringify({ a: "act-1", d: "approve", e: t.expiresAt })).toString("base64url");
    const forged = `${body}.${createHmac("sha256", "").update(body).digest("base64url")}`;
    for (const weak of ["", "   ", "\t\n"]) {
      expect(() => signApproval(weak, t)).toThrow(ApprovalSecretError);
      expect(() => verifyApproval(weak, forged)).toThrow(ApprovalSecretError);
      expect(approvalSecretProblem(weak)).toMatch(/APPROVAL_SECRET is not set/);
    }
    expect(approvalSecretProblem(undefined)).toBe("APPROVAL_SECRET is not set");
    expect(approvalSecretProblem("k")).toBeUndefined();
    // A real key never accepts the empty-key forgery.
    expect(verifyApproval(secret, forged)).toEqual({ ok: false, reason: "bad-signature" });
    // composeAlert signs through the same check: no alert goes out with guessable links.
    expect(() => composeAlert({ title: "t", body: "b", actionId: "a1", mode: "approve", secondTap: false, approvalBaseUrl: "https://x", secret: "", expiresAt: new Date(t.expiresAt), ntfyTopic: "t" })).toThrow(ApprovalSecretError);
  });
});

describe("approval tokens covering several moves", () => {
  const exp = new Date("2026-10-18T16:00:00Z").getTime();
  it("carry every action id, the first one first, without duplicates, and verify back to the same list", () => {
    const tok = signApproval(K, { actionId: "a1", actionIds: ["a2", "a1", "a3"], decision: "done", expiresAt: exp });
    const v = verifyApproval(K, tok, new Date(exp - 1000));
    expect(v.ok && tokenActionIds(v.token)).toEqual(["a1", "a2", "a3"]);
    expect(v.ok && v.token.actionIds).toEqual(["a1", "a2", "a3"]);
    const single = verifyApproval(K, signApproval(K, { actionId: "a1", decision: "reject", expiresAt: exp }), new Date(exp - 1000));
    expect(single.ok && tokenActionIds(single.token)).toEqual(["a1"]);
    expect(single.ok && single.token.actionIds).toBeUndefined();
    // A single-action token is byte-identical to what the one-id format produced: old links keep working.
    expect(signApproval(K, { actionId: "a1", actionIds: ["a1"], decision: "reject", expiresAt: exp })).toBe(signApproval(K, { actionId: "a1", decision: "reject", expiresAt: exp }));
  });
  it("refuses a sibling list that is not a list of strings", () => {
    const body = Buffer.from(JSON.stringify({ a: "a1", d: "done", e: exp, s: [1] })).toString("base64url");
    const mac = createHmac("sha256", K).update(body).digest("base64url");
    expect(verifyApproval(K, `${body}.${mac}`, new Date(exp - 1000))).toEqual({ ok: false, reason: "malformed" });
  });
  it("composeAlert signs every button with the full list", () => {
    const a = composeAlert({ title: "t", body: "b", actionId: "a1", actionIds: ["a1", "a2"], mode: "manual", approvalBaseUrl: "https://fa.example", secret: K, expiresAt: new Date(exp), ntfyTopic: "x" });
    for (const btn of a.ntfy.actions!.filter((x) => x.kind === "http")) {
      const v = verifyApproval(K, btn.url.split("/a/")[1]!, new Date(exp - 1000));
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
  const base = { title: "Week 6 lineup", body: "QB Allen...", approvalBaseUrl: "https://fa.example", secret: K, expiresAt: new Date("2026-10-18T16:00:00Z"), ntfyTopic: "topic" };
  it("manual platforms get Open/Done/Skip; executing platforms get Approve/Reject", () => {
    const manual = composeAlert({ ...base, actionId: "a1", mode: "manual", platformUrl: "https://football.fantasysports.yahoo.com/f1/751011/6" });
    expect(manual.ntfy.actions!.map((a) => a.label)).toEqual(["Open Yahoo", "Done", "Skip"]);
    // The Hawks' alert opens Fantrax, and says so (the label was always "Open Yahoo").
    const hawks = composeAlert({ ...base, actionId: "a3", mode: "manual", platformUrl: "https://www.fantrax.com/fantasy/league/x/team/roster", platformLabel: "Open Fantrax" });
    expect(hawks.ntfy.actions![0]).toMatchObject({ label: "Open Fantrax", kind: "view" });
    const done = manual.ntfy.actions![1]!.url.split("/a/")[1]!;
    expect(verifyApproval(K, done, new Date("2026-10-18T15:00:00Z"))).toMatchObject({ ok: true, token: { actionId: "a1", decision: "done" } });
    const approve = composeAlert({ ...base, actionId: "a2", mode: "approve", secondTap: false });
    expect(approve.ntfy.actions!.map((a) => a.label)).toEqual(["Approve", "Reject"]);
    expect((approve.slack.blocks[2] as { elements: unknown[] }).elements).toHaveLength(2);
    const info = composeAlert({ ...base, mode: "info" });
    expect(info.ntfy.actions).toEqual([]);
  });
  it("a move that cannot be taken back asks \"Yes, send it\" on Slack's Approve, and ntfy opens the page that asks (audit U-09)", () => {
    const once = composeAlert({ ...base, actionId: "a2", mode: "approve", secondTap: false });
    const twice = composeAlert({ ...base, actionId: "a2", mode: "approve", secondTap: true });
    const buttons = (a: typeof once) => (a.slack.blocks[2] as { elements: Array<{ text: { text: string }; confirm?: unknown }> }).elements;
    expect(buttons(once).map((b) => b.confirm)).toEqual([undefined, undefined]);
    expect(buttons(twice)[0]).toMatchObject({ text: { text: "Approve" }, confirm: { title: { type: "plain_text", text: "Send it?" }, text: { type: "plain_text", text: "This can't be taken back once it goes out." }, confirm: { type: "plain_text", text: "Yes, send it" }, deny: { type: "plain_text", text: "Not yet" }, style: "primary" } });
    // Reject stays one tap.
    expect(buttons(twice)[1]!.confirm).toBeUndefined();
    expect(twice.ntfy.actions!.map((a) => [a.label, a.kind])).toEqual([["Approve", "view"], ["Reject", "http"]]);
    expect(once.ntfy.actions!.map((a) => [a.label, a.kind])).toEqual([["Approve", "http"], ["Reject", "http"]]);
    expect(JSON.parse(String(ntfyRequest("https://ntfy.sh", twice.ntfy).init.body)).actions[0]).toMatchObject({ action: "view", label: "Approve", url: expect.stringContaining("https://fa.example/a/") });
  });
  it("an alert over too many moves for Slack's button values posts without its buttons, not at all (needs-confirmation 14)", () => {
    const ids = Array.from({ length: 40 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const big = composeAlert({ ...base, actionId: ids[0], actionIds: ids, mode: "approve", secondTap: false });
    // Slack refuses a whole message whose button value is over 2,000 characters (about 36 moves in one link).
    expect(big.slack.blocks).toHaveLength(2);
    expect(JSON.stringify(big.slack.blocks)).toContain("approve them on the site");
    expect(big.ntfy.actions!.map((a) => a.label)).toEqual(["Approve", "Reject"]);
    const small = composeAlert({ ...base, actionId: ids[0], actionIds: ids.slice(0, 5), mode: "approve", secondTap: false });
    const values = (small.slack.blocks[2] as { elements: Array<{ value: string }> }).elements.map((e) => e.value);
    expect(values).toHaveLength(2);
    expect(Math.max(...values.map((v) => v.length))).toBeLessThanOrEqual(SLACK_BUTTON_VALUE_MAX);
  });
  it("tags an alert football unless told otherwise, so a Hawks or system alert is not a football one (audit BUG-208)", () => {
    expect(composeAlert({ ...base, mode: "info" }).ntfy.tags).toEqual(["football"]);
    expect(composeAlert({ ...base, mode: "info", tags: ["basketball"] }).ntfy.tags).toEqual(["basketball"]);
    expect(composeAlert({ ...base, mode: "info", tags: ["warning"] }).ntfy.tags).toEqual(["warning"]);
  });
});

describe("sendPush: ntfy and Slack, each on its own", () => {
  const ntfy = { topic: "t", title: "Week 8", body: "2 moves" };
  /** A fetch that answers ntfy with `ntfyStatus` and Slack with `slackOk`, recording every call. */
  function fake(ntfyStatus: number, slackOk = true) {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      if (url.startsWith("https://slack.com")) return new Response(JSON.stringify(slackOk ? { ok: true } : { ok: false, error: "channel_not_found" }));
      return new Response(ntfyStatus === 200 ? "{}" : '{"error":"limit reached: daily message quota reached"}', { status: ntfyStatus });
    }) as typeof fetch;
    return { fn, calls };
  }
  const slack = { token: "xoxb-1", channel: "U1" };
  it("ntfy alone when Slack is not set up", async () => {
    const f = fake(200);
    expect(await sendPush({ ntfyServer: "https://ntfy.sh" }, { ntfy }, f.fn)).toEqual({ delivered: ["ntfy"], failed: [] });
    expect(f.calls).toHaveLength(1);
  });
  it("still sends the Slack DM when ntfy refuses (the shared-IP daily quota), and says what failed", async () => {
    const f = fake(429);
    const out = await sendPush({ ntfyServer: "https://ntfy.sh", slack }, { ntfy }, f.fn);
    expect(out.delivered).toEqual(["slack"]);
    expect(out.failed).toEqual([{ channel: "ntfy", error: expect.stringMatching(/^ntfy 429: .*quota/) }]);
    // Without composed blocks the DM carries the ntfy title and body.
    expect(f.calls[1]!.body).toMatchObject({ channel: "U1", text: "Week 8\n2 moves" });
  });
  it("uses the composed Slack blocks (with their buttons) when given; a Slack error leaves ntfy delivered", async () => {
    const alert = composeAlert({ title: "T-90", body: "lineup", actionId: "a1", mode: "approve", secondTap: false, approvalBaseUrl: "https://x", secret: K, expiresAt: new Date(Date.now() + 60_000), ntfyTopic: "t" });
    const ok = fake(200);
    await sendPush({ ntfyServer: "https://ntfy.sh", slack }, alert, ok.fn);
    expect(ok.calls[1]!.body).toMatchObject({ blocks: alert.slack.blocks });
    const slackDown = fake(200, false);
    expect(await sendPush({ ntfyServer: "https://ntfy.sh", slack }, alert, slackDown.fn)).toEqual({ delivered: ["ntfy"], failed: [{ channel: "slack", error: "Slack: channel_not_found" }] });
  });
  it("throws only when no channel delivered", async () => {
    await expect(sendPush({ ntfyServer: "https://ntfy.sh" }, { ntfy }, fake(429).fn)).rejects.toThrow(PushFailedError);
    const both = sendPush({ ntfyServer: "https://ntfy.sh", slack }, { ntfy }, fake(503, false).fn);
    await expect(both).rejects.toThrow(/ntfy: ntfy 503.*; slack: Slack: channel_not_found/);
  });
  it("retries a Slack rate limit once after Retry-After, and names the status of an answer that is not JSON (audit R-21)", async () => {
    const answers = (list: Response[]) => {
      let calls = 0;
      const fn = (async () => list[calls++]!) as unknown as typeof fetch;
      return { fn, calls: () => calls };
    };
    const limited = () => new Response(JSON.stringify({ ok: false, error: "ratelimited" }), { status: 429, headers: { "retry-after": "2" } });
    const fine = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    const once = answers([limited(), fine()]);
    await postSlackMessage("xoxb-1", "U1", "t", [], once.fn, 10_000, { sleep });
    expect(once.calls()).toBe(2);
    expect(slept).toEqual([2_000]);
    // One retry only: a second rate limit fails the channel with Slack's own word.
    const twice = answers([limited(), limited(), fine()]);
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], twice.fn, 10_000, { sleep })).rejects.toThrow("Slack: ratelimited");
    expect(twice.calls()).toBe(2);
    // A wait that does not fit is not waited for.
    const long = answers([new Response(JSON.stringify({ ok: false, error: "ratelimited" }), { status: 429, headers: { "retry-after": "30" } }), fine()]);
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], long.fn, 10_000, { sleep })).rejects.toThrow("Slack: ratelimited");
    expect(long.calls()).toBe(1);
    // An HTML error page: the status, never "Unexpected token <".
    const html = answers([new Response("<html>Bad Gateway</html>", { status: 502 })]);
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], html.fn, 10_000, { sleep })).rejects.toThrow("Slack: HTTP 502");
    // Slack's own refusal reads as before.
    const refused = answers([new Response(JSON.stringify({ ok: false, error: "channel_not_found" }), { status: 200 })]);
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], refused.fn, 10_000, { sleep })).rejects.toThrow("Slack: channel_not_found");
  });

  it("a DM whose request got no answer is tried once more; a timeout is not (audit R-18)", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    let calls = 0;
    const dropThenOk = (async () => {
      if (calls++ === 0) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], dropThenOk, 10_000, { sleep })).resolves.toBeUndefined();
    expect(calls).toBe(2);
    expect(waits).toEqual([1_000]);
    let drops = 0;
    const alwaysDrop = (async () => {
      drops++;
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], alwaysDrop, 10_000, { sleep })).rejects.toThrow("fetch failed");
    expect(drops).toBe(2);
    let timeouts = 0;
    const timeout = (async () => {
      timeouts++;
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    }) as typeof fetch;
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], timeout, 10_000, { sleep })).rejects.toThrow("timeout");
    expect(timeouts).toBe(1);
  });
  it("gives up on a channel that does not answer in 10 seconds (audit BUG-207)", async () => {
    expect(PUSH_TIMEOUT_MS).toBe(10_000);
    const signals: Array<AbortSignal | null | undefined> = [];
    // A server that never answers: only the request's own signal ends it.
    const hang = ((_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }) as typeof fetch;
    await expect(sendNtfy("https://ntfy.sh", ntfy, hang, 20)).rejects.toThrow(/timeout|aborted/i);
    await expect(postSlackMessage("xoxb-1", "U1", "t", [], hang, 20)).rejects.toThrow(/timeout|aborted/i);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    // Through sendPush (the default 10 seconds): each request carries its own signal.
    const ok = fake(200);
    const seen: Array<AbortSignal | null | undefined> = [];
    const watch = (async (url: string, init?: RequestInit) => {
      seen.push(init?.signal);
      return ok.fn(url, init);
    }) as typeof fetch;
    await sendPush({ ntfyServer: "https://ntfy.sh", slack }, { ntfy }, watch);
    expect(seen).toHaveLength(2);
    expect(seen.every((s) => s instanceof AbortSignal && !s.aborted)).toBe(true);
  });
  it("leaves ntfy out unless it is on (off since Nov 13 2026), and says so when no channel is set up at all", async () => {
    const f = fake(200);
    expect(await sendPush({ slack }, { ntfy }, f.fn)).toEqual({ delivered: ["slack"], failed: [] });
    expect(f.calls.map((c) => c.url)).toEqual(["https://slack.com/api/chat.postMessage"]);
    await expect(sendPush({}, { ntfy }, f.fn)).rejects.toThrow(/no push channel is set up/);
    expect(ntfyOn({})).toBe(false);
    expect(ntfyOn({ NTFY_ON: "1" })).toBe(true);
    expect(ntfyOn({ NTFY_ON: "true" })).toBe(true);
    expect(ntfyOn({ NTFY_ON: "0" })).toBe(false);
  });
});

describe("a long Slack body", () => {
  it("is cut at a line break with a note saying so, never silently (audit, Dec 1 2026)", async () => {
    const { SLACK_BODY_MAX, clipBody, slackBlocks } = await import("../src/slack");
    expect(clipBody("short")).toBe("short");
    const long = Array.from({ length: 80 }, (_, i) => `line ${i}: ${"x".repeat(40)}`).join("\n");
    const cut = clipBody(long);
    expect(cut.length).toBeLessThanOrEqual(SLACK_BODY_MAX);
    expect(cut.endsWith("… (cut here: the rest is on the site)")).toBe(true);
    expect(long.startsWith(cut.slice(0, cut.lastIndexOf("\n…")))).toBe(true);
    expect(cut.slice(0, cut.lastIndexOf("\n…")).split("\n").every((l) => /^line \d+: x{40}$/.test(l))).toBe(true);
    expect(JSON.stringify(slackBlocks("t", long))).toContain("cut here");
  });
});
