/**
 * The Fantrax connector on Kyle's real capture of Oct 21 2026: the roster reader, the fieldMap against the body
 * Fantrax's own page sent, setLineup's preview/execute/re-read flow on a recorded transport, and the allow list.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset, validateLineup } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { buildFieldMap, CookieFantraxTransport, FantraxBrowserUnavailableError, FantraxClient, FantraxNotSentError, ForbiddenMethodError, LoginRequiredError, nothingSent, parseRosterInfo, RecordedTransport, rulesSlot, setLineup, toRulesRoster } from "../src";

const root = join(import.meta.dirname, "..", "..", "..", "..");
const fx = (name: string) => JSON.parse(readFileSync(join(root, "fixtures/hawks/fantrax", name), "utf8"));
const rosterResponse = fx("team-roster-2026-10-21.json");
const rosterData = rosterResponse.responses[0].data;
const recorded = fx("recorded-lineup-change-2026-10-21.json");
const ruleset = requireRuleset(JSON.parse(readFileSync(join(root, "leagues/hawks/ruleset.v1.json"), "utf8")));
const LEAGUE = "42tulb4qmo1jpsta";
const TEAM = "ey8ec4urmo1jpsti";
const BOGI = "03e6u"; // G, active
const PETERSON = "076t9"; // G, active (after Kyle's change)
const TOPIC = "06mk4"; // FLX-eligible G, reserve
const TRENT = "04qse"; // G,F reserve
const NGOY = "076tx"; // minors

describe("the real roster of Oct 21 2026", () => {
  const roster = parseRosterInfo(rosterData);
  it("reads the team, the period and every player with status, slot and eligibility", () => {
    expect(roster.teamId).toBe(TEAM);
    expect(roster.period).toBe(2);
    expect(roster.players).toHaveLength(17);
    const by = new Map(roster.players.map((p) => [p.name, p]));
    expect(by.get("Bogdan Bogdanovic")).toMatchObject({ scorerId: BOGI, nbaTeam: "HOU", position: "G,F", positions: ["G", "F"], status: "active", posCode: "G", eligiblePosIds: ["302", "306", "307"], locked: false });
    expect(by.get("Cameron Thomas")).toMatchObject({ nbaTeam: undefined, status: "reserve" });
    expect(by.get("Narcisse Ngoy")).toMatchObject({ scorerId: NGOY, status: "minors" });
    expect(by.get("Nikola Topic")!.eligibleStatusIds).toContain("3"); // IR-eligible
    expect(roster.statusTotals.map((t) => `${t.name} ${t.total}/${t.max}`)).toEqual(["Active 6/6", "Reserve 7/9", "Inj Res 0/Unlimited", "Minors 4/10"]);
    expect(roster.lineupChangeSystem).toBe("EASY_CLICK");
    expect(roster.applyToFuturePeriods).toBe(true);
    expect(roster.opponentTeamIds).toEqual(["z76sg6tsmo1jpsti"]);
  });
  it("is a legal lineup under the Hawks ruleset with minors set aside", () => {
    const { players, lineup, minors } = toRulesRoster(roster);
    expect(players).toHaveLength(13);
    expect(minors).toHaveLength(4);
    expect(lineup.filter((a) => !["BN", "IR"].includes(a.slot)).map((a) => a.slot).sort()).toEqual(["C", "F", "F", "FLX", "G", "G"]);
    expect(validateLineup(ruleset, players, lineup).filter((v) => v.severity === "error")).toEqual([]);
  });
});

describe("the fieldMap", () => {
  it("reproduces the body Fantrax's own page sent for the roster as it stood", () => {
    const roster = parseRosterInfo(rosterData);
    // The capture is the roster after Kyle's recorded change, so an empty wanted list must equal the executed body.
    const sent = recorded.exchanges[1].request.msgs[0].data;
    expect(sent.confirm).toBeUndefined();
    const mine = buildFieldMap(roster, []);
    const sentMap = sent.fieldMap as Record<string, { posId: string; stId: string }>;
    expect(Object.keys(mine).sort()).toEqual(Object.keys(sentMap).sort());
    for (const [id, f] of Object.entries(sentMap)) {
      expect(mine[id]!.stId, id).toBe(f.stId);
      // A starter's posId is his slot and must match; a reserve's is cosmetic (the page sent Poole, G-only, as 306 and
      // Fantrax re-listed him at 302), so only stId is compared off the active unit.
      if (f.stId === "1") expect(mine[id]!.posId, id).toBe(f.posId);
    }
    expect(roster.period).toBe(sent.rosterLimitPeriod);
    expect(roster.teamId).toBe(sent.fantasyTeamId);
  });
  it("moves a reserve into a slot and a starter to the bench at his listed position", () => {
    const roster = parseRosterInfo(rosterData);
    const map = buildFieldMap(roster, [
      { slot: "BN", playerId: PETERSON },
      { slot: "G", playerId: TRENT },
    ]);
    expect(map[TRENT]).toEqual({ posId: "302", stId: "1" });
    expect(map[PETERSON]).toEqual({ posId: "302", stId: "2" });
    expect(map[NGOY]).toEqual({ posId: "305", stId: "9" });
  });
});

function playback(opts: { previewChanges?: Array<{ scorerId: string; text: string }>; apply?: boolean; execError?: string; previewError?: string } = {}) {
  let current = JSON.parse(JSON.stringify(rosterData));
  const t = new RecordedTransport({
    getTeamRosterInfo: () => current,
    confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => {
      if (data.confirm === true) {
        if (opts.previewError) return { fantasyResponse: { msgType: "ERROR", mainMsg: opts.previewError } };
        return { fantasyResponse: { msgType: "CONFIRM", mainMsg: "Please confirm", lineupChanges: opts.previewChanges ?? [] } };
      }
      if (opts.execError) return { fantasyResponse: { msgType: "ERROR", errorMsg: opts.execError } };
      if (opts.apply !== false) {
        const fm = data.fieldMap as Record<string, { posId: string; stId: string }>;
        current = JSON.parse(JSON.stringify(rosterData));
        for (const row of current.tables[0].rows) {
          const f = row.scorer && fm[row.scorer.scorerId];
          if (f) {
            row.posId = f.posId;
            row.statusId = f.stId;
          }
        }
      }
      return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] } };
    },
  });
  return t;
}

describe("setLineup", () => {
  const swap = [
    { slot: "BN", playerId: PETERSON },
    { slot: "G", playerId: TRENT },
  ];
  it("previews, executes and confirms from the re-read", async () => {
    const t = playback({ previewChanges: [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }] });
    const client = new FantraxClient(t, LEAGUE, { allowWrites: true });
    const res = await setLineup(client, { ruleset, lineup: swap, period: 2 });
    expect(res.outcome).toBe("confirmed");
    if (res.outcome !== "confirmed") return;
    expect(res.posted).toBe(true);
    expect(res.moves).toEqual([
      { scorerId: PETERSON, name: "Darryn Peterson", from: "G", to: "BN" },
      { scorerId: TRENT, name: "Gary Trent", from: "BN", to: "G" },
    ]);
    expect(res.preview).toEqual(["Gary Trent: Reserve to Active", "Darryn Peterson: Active to Reserve"]);
    expect(client.calls.map((c) => c.method)).toEqual(["getTeamRosterInfo", "confirmOrExecuteTeamRosterChanges", "confirmOrExecuteTeamRosterChanges", "getTeamRosterInfo"]);
    const bodies = t.posts.map((p) => (p.body as { msgs: Array<{ data: Record<string, unknown> }> }).msgs[0]!.data);
    expect(bodies[1]).toMatchObject({ confirm: true, adminMode: false, daily: false, rosterLimitPeriod: 2, fantasyTeamId: TEAM, applyToFuturePeriods: true });
    expect(bodies[2]!.confirm).toBeUndefined();
    expect(res.after.find((a) => a.playerId === TRENT)?.slot).toBe("G");
  });
  it("hands both roster reads to onRead, before the change and after it", async () => {
    const t = playback({ previewChanges: [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }] });
    const client = new FantraxClient(t, LEAGUE, { allowWrites: true });
    const reads: string[] = [];
    const res = await setLineup(client, { ruleset, lineup: swap, period: 2, onRead: (phase, data) => reads.push(`${phase}:${(data as { tables: unknown[] }).tables.length}`) });
    expect(res.outcome).toBe("confirmed");
    expect(reads).toEqual(["before:1", "after:1"]);
  });
  it("does nothing when the lineup already matches, and never for the wrong period", async () => {
    const t = playback();
    const client = new FantraxClient(t, LEAGUE, { allowWrites: true });
    expect(await setLineup(client, { ruleset, lineup: [{ slot: "G", playerId: BOGI }] })).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
    expect(await setLineup(client, { ruleset, lineup: swap, period: 3 })).toMatchObject({ outcome: "failed", posted: false });
    expect(client.calls.filter((c) => c.write)).toEqual([]);
  });
  it("refuses an illegal lineup, a minors move and an IR move without posting", async () => {
    const t = playback();
    const client = new FantraxClient(t, LEAGUE, { allowWrites: true });
    const bad = await setLineup(client, { ruleset, lineup: [{ slot: "C", playerId: BOGI }] }); // a guard at C
    expect(bad).toMatchObject({ outcome: "failed", posted: false });
    expect((bad as { reason: string }).reason).toMatch(/not legal/);
    expect((await setLineup(client, { ruleset, lineup: [{ slot: "BN", playerId: NGOY }] }) as { reason: string }).reason).toMatch(/G-League/);
    expect((await setLineup(client, { ruleset, lineup: [{ slot: "IR", playerId: TOPIC }] }) as { reason: string }).reason).toMatch(/roster move/);
    expect(client.calls.filter((c) => c.write)).toEqual([]);
  });
  it("stops when the preview lists other moves than wanted, and when Fantrax refuses", async () => {
    const other = playback({ previewChanges: [{ scorerId: BOGI, text: "Active to Reserve" }] });
    const r1 = await setLineup(new FantraxClient(other, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(r1).toMatchObject({ outcome: "failed", posted: false });
    expect((r1 as { reason: string }).reason).toMatch(/different moves/);
    expect(other.posts.filter((p) => (p.body as { msgs: Array<{ data: { confirm?: boolean } }> }).msgs[0]!.data.confirm === undefined && String((p.body as { msgs: Array<{ method: string }> }).msgs[0]!.method).startsWith("confirm"))).toHaveLength(0);

    const refused = playback({ previewError: "Lineup is locked for this period" });
    const r2 = await setLineup(new FantraxClient(refused, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect((r2 as { reason: string }).reason).toMatch(/locked/);

    const execFail = playback({ previewChanges: [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }], execError: "Too late" });
    const r3 = await setLineup(new FantraxClient(execFail, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(r3).toMatchObject({ outcome: "failed", posted: true });
  });
  it("a browser that cannot open, or a login, before anything is executed goes to the caller (nothing was done)", async () => {
    const changes = [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }];
    // Fail the n-th post the way the browser transport does: before the request leaves.
    const failing = (n: number, err: Error) => {
      const inner = playback({ previewChanges: changes });
      let k = 0;
      return { posts: inner.posts, post: async (url: string, body: unknown) => (++k === n ? Promise.reject(err) : inner.post(url, body)) };
    };
    for (const [n, err] of [
      [1, new FantraxBrowserUnavailableError("ECONNREFUSED")],
      [1, new LoginRequiredError("redirected to /login")],
      [2, new FantraxBrowserUnavailableError("ECONNREFUSED")],
      [2, new LoginRequiredError("status 401")],
      [3, new FantraxBrowserUnavailableError("ECONNREFUSED")],
    ] as const) {
      const t = failing(n, err);
      await expect(setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).rejects.toBe(err);
    }
    // After the execute went out, an unavailable browser on the re-read is an unverified post, as before.
    const reRead = failing(4, new FantraxBrowserUnavailableError("ECONNREFUSED"));
    expect(await setLineup(new FantraxClient(reRead, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true });
  });
  it("a sign-in stop the transport hits before sending the execute goes to the caller, never 'posted' (audit BUG-017)", async () => {
    const changes = [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }];
    const failing = (n: number, err: Error) => {
      const inner = playback({ previewChanges: changes });
      let k = 0;
      return { posts: inner.posts, post: async (url: string, body: unknown) => (++k === n ? Promise.reject(err) : inner.post(url, body)) };
    };
    // The reopen's login page or bot check (beforeSend): re-thrown like the read's and the preview's.
    const before = new LoginRequiredError("a CAPTCHA or bot check instead of Fantrax", true);
    expect(nothingSent(before)).toBe(true);
    await expect(setLineup(new FantraxClient(failing(3, before), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).rejects.toBe(before);
    // Any other error thrown before the request left is a failure that says nothing was posted.
    const refused = failing(3, new FantraxNotSentError("refusing a non-Fantrax url"));
    expect(await setLineup(new FantraxClient(refused, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not sent/) });
    // Fantrax answering the execute itself with a sign-in: the request did leave, so it stays an unverified post.
    const answered = new LoginRequiredError("status 401");
    expect(nothingSent(answered)).toBe(false);
    expect(await setLineup(new FantraxClient(failing(3, answered), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true });
    // A Browserless error is a not-sent error too.
    expect(nothingSent(new FantraxBrowserUnavailableError("x"))).toBe(true);
    expect(new FantraxBrowserUnavailableError("x")).toBeInstanceOf(FantraxNotSentError);
  });
  it("never moves a player Fantrax shows on IR out of IR (audit BUG-016)", async () => {
    // Topic was on the bench when the plan was made, then put on IR before the row ran.
    const data = JSON.parse(JSON.stringify(rosterData));
    for (const row of data.tables[0].rows) if (row.scorer?.scorerId === TOPIC) row.statusId = "3";
    const t = new RecordedTransport({ getTeamRosterInfo: () => data, confirmOrExecuteTeamRosterChanges: () => ({ fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] } }) });
    const client = new FantraxClient(t, LEAGUE, { allowWrites: true });
    const toBench = await setLineup(client, { ruleset, lineup: [{ slot: "BN", playerId: TOPIC }] });
    expect(toBench).toMatchObject({ outcome: "failed", posted: false });
    expect((toBench as { reason: string }).reason).toMatch(/on IR.*IR activation/);
    const toStart = await setLineup(client, { ruleset, lineup: [{ slot: "G", playerId: TOPIC }, { slot: "BN", playerId: PETERSON }] });
    expect(toStart).toMatchObject({ outcome: "failed", posted: false });
    expect((toStart as { reason: string }).reason).toMatch(/IR activation/);
    expect(client.calls.filter((c) => c.write)).toEqual([]);
    // Left where he is, he is no move at all.
    expect(await setLineup(client, { ruleset, lineup: [{ slot: "IR", playerId: TOPIC }] })).toMatchObject({ outcome: "confirmed", posted: false, moves: [] });
  });
  it("reports a save that Fantrax accepted but did not apply", async () => {
    const t = playback({ previewChanges: [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }], apply: false });
    const res = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(res).toMatchObject({ outcome: "failed", posted: true });
    expect((res as { reason: string }).reason).toMatch(/re-read/);
  });
});

describe("the client", () => {
  it("refuses unknown methods and writes on a read-only client, and reports a login bounce", async () => {
    const t = playback();
    const ro = new FantraxClient(t, LEAGUE);
    await expect(ro.call("getFantasyTeamsXYZ")).rejects.toThrow(ForbiddenMethodError);
    await expect(ro.call("confirmOrExecuteTeamRosterChanges", {})).rejects.toThrow(ForbiddenMethodError);
    expect(t.posts).toEqual([]);
    const bounce = new FantraxClient({ post: async (url) => ({ status: 302, text: "", finalUrl: "https://www.fantrax.com/login?next=x" }) }, LEAGUE);
    await expect(bounce.call("getTeamRosterInfo")).rejects.toThrow(LoginRequiredError);
    const html = new FantraxClient({ post: async (url) => ({ status: 200, text: '<html><input type="password"></html>', finalUrl: url }) }, LEAGUE);
    await expect(html.call("getTeamRosterInfo")).rejects.toThrow(LoginRequiredError);
  });
  it("cookie transport posts text/plain JSON with the cookie", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ responses: [{ data: rosterData }] }), { status: 200 });
    }) as typeof fetch;
    const client = new FantraxClient(new CookieFantraxTransport({ cookie: "JSESSIONID=abc", fetchImpl }), LEAGUE);
    const data = await client.call("getTeamRosterInfo");
    expect(parseRosterInfo(data).teamId).toBe(TEAM);
    expect(calls[0]!.url).toBe(`https://www.fantrax.com/fxpa/req?leagueId=${LEAGUE}`);
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h.cookie).toBe("JSESSIONID=abc");
    expect(h["content-type"]).toBe("text/plain");
    expect(calls[0]!.init.body).toBe(JSON.stringify({ msgs: [{ method: "getTeamRosterInfo", data: { leagueId: LEAGUE } }] }));
  });
  it("rulesSlot maps statuses", () => {
    const roster = parseRosterInfo(rosterData);
    expect(rulesSlot(roster.players.find((p) => p.scorerId === BOGI)!)).toBe("G");
    expect(rulesSlot(roster.players.find((p) => p.scorerId === TRENT)!)).toBe("BN");
    expect(rulesSlot(roster.players.find((p) => p.scorerId === NGOY)!)).toBeUndefined();
  });
});
