/**
 * The Fantrax connector on Kyle's real capture of Oct 21 2026: the roster reader, the fieldMap against the body
 * Fantrax's own page sent, setLineup's preview/execute/re-read flow on a recorded transport, and the allow list.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requireRuleset, validateLineup } from "@fa/rules";
import { describe, expect, it } from "vitest";
import { buildFieldMap, CookieFantraxTransport, FantraxBrowserUnavailableError, FantraxClient, FantraxNotSentError, FantraxTransportError, ForbiddenMethodError, LoginRequiredError, nothingSent, parseRosterInfo, POSITION_IDS, previewDestination, previewPeriod, RecordedTransport, rulesSlot, setLineup, toRulesRoster } from "../src";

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
  it("reads each row's game from the column the header names Opponent, never by position (audit D-10)", () => {
    expect(roster.opponentColumn).toBe("header");
    expect(roster.players.find((p) => p.scorerId === BOGI)!.opponent).toBe("DAL<br/>Wed 5:30PM");
    // Fantrax adds a column in front: the header still finds the opponent.
    const shifted = structuredClone(rosterData);
    const t = shifted.tables[0];
    t.header.cells.unshift({ key: "rank", name: "Rank", shortName: "Rk" });
    for (const r of t.rows) if (Array.isArray(r.cells)) r.cells.unshift({ content: "1" });
    const moved = parseRosterInfo(shifted);
    expect(moved.opponentColumn).toBe("header");
    expect(moved.players.find((p) => p.scorerId === BOGI)!.opponent).toBe("DAL<br/>Wed 5:30PM");
    // A header with no Opponent column: every cell is empty and the roster says the column is missing.
    const gone = structuredClone(rosterData);
    gone.tables[0].header.cells = gone.tables[0].header.cells.filter((c: { key?: string }) => c.key !== "opponent");
    const missing = parseRosterInfo(gone);
    expect(missing.opponentColumn).toBe("missing");
    expect(missing.players.every((p) => p.opponent === "")).toBe(true);
    // No header at all: the second cell, as before.
    const bare = structuredClone(rosterData);
    delete bare.tables[0].header;
    const assumed = parseRosterInfo(bare);
    expect(assumed.opponentColumn).toBe("assumed");
    expect(assumed.players.find((p) => p.scorerId === BOGI)!.opponent).toBe("DAL<br/>Wed 5:30PM");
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

function playback(opts: { previewChanges?: Array<{ scorerId: string; text: string }>; apply?: boolean; execError?: string; previewError?: string; noSwapControls?: boolean } = {}) {
  let current = JSON.parse(JSON.stringify(rosterData));
  const t = new RecordedTransport({
    getTeamRosterInfo: () => {
      if (!opts.noSwapControls) return current;
      const read = JSON.parse(JSON.stringify(current)) as { tables: Array<{ rows: Array<Record<string, unknown>> }> };
      for (const row of read.tables[0]!.rows) delete row.actions;
      return read;
    },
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
  it("with the lock marks not believed (audit BUG-038), the moves go to Fantrax's preview, which decides", async () => {
    // Every row without its swap control: the planner read that as a changed page, not as locks (audit D-10).
    const unmarked = () => playback({ noSwapControls: true, previewChanges: [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }] });
    const believed = await setLineup(new FantraxClient(unmarked(), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap, period: 2 });
    expect(believed).toMatchObject({ outcome: "failed", posted: false });
    const client = new FantraxClient(unmarked(), LEAGUE, { allowWrites: true });
    const res = await setLineup(client, { ruleset, lineup: swap, period: 2, ignoreLockMarks: true });
    expect(res).toMatchObject({ outcome: "confirmed", posted: true });
    expect(client.calls.map((c) => c.method)).toEqual(["getTeamRosterInfo", "confirmOrExecuteTeamRosterChanges", "confirmOrExecuteTeamRosterChanges", "getTeamRosterInfo"]);
    // Fantrax refusing at its preview still sends nothing.
    const refused = playback({ noSwapControls: true, previewError: "Lineup is locked for this period" });
    expect(await setLineup(new FantraxClient(refused, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap, ignoreLockMarks: true })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/locked/) });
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
    // After the execute went out, an unavailable browser on the re-read gets one more read (a harmless read; the write
    // is never re-sent): a re-read that then shows the lineup confirms it (audit, Dec 1 2026).
    const reRead = failing(4, new FantraxBrowserUnavailableError("ECONNREFUSED"));
    expect(await setLineup(new FantraxClient(reRead, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "confirmed", posted: true });
    expect(reRead.posts.filter((p) => JSON.stringify(p).includes("confirmOrExecuteTeamRosterChanges")).length).toBeLessThanOrEqual(2); // the preview and one execute
    // Twice in a row it is an unverified post, as before; so is any other error on the first re-read.
    const twice = (() => {
      const inner = playback({ previewChanges: changes });
      let k = 0;
      return { posts: inner.posts, post: async (url: string, body: unknown) => (++k >= 4 ? Promise.reject(new FantraxBrowserUnavailableError("ECONNREFUSED")) : inner.post(url, body)) };
    })();
    expect(await setLineup(new FantraxClient(twice, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read failed twice/) });
    const other = failing(4, new Error("boom"));
    expect(await setLineup(new FantraxClient(other, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read failed: boom/) });
  });
  it("a save whose answer is lost or refused is settled by a re-read, and only a re-read that cannot settle it stays unverified (audit X-07)", async () => {
    const changes = [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }];
    /** The execute (the third call) lands or not on Fantrax, then its answer is lost. */
    const lostAnswer = (lands: boolean, rereads: (n: number) => Error | undefined = () => undefined) => {
      const inner = playback({ previewChanges: changes, apply: lands });
      let k = 0;
      return {
        posts: inner.posts,
        post: async (url: string, body: unknown) => {
          k++;
          if (k === 3) {
            await inner.post(url, body);
            throw new FantraxTransportError("no answer from the Browserless browser: Target page, context or browser has been closed");
          }
          const err = k > 3 ? rereads(k - 3) : undefined;
          return err ? Promise.reject(err) : inner.post(url, body);
        },
      };
    };
    // Fantrax has the lineup: confirmed, the lost answer kept as a warning.
    const landed = await setLineup(new FantraxClient(lostAnswer(true), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(landed).toMatchObject({ outcome: "confirmed", posted: true, warnings: [expect.stringMatching(/^execute failed: .*but the re-read shows every wanted slot$/)] });
    // Fantrax has the old lineup: nothing changed, nothing to hold.
    expect(await setLineup(new FantraxClient(lostAnswer(false), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true, unchanged: true, reason: expect.stringMatching(/the re-read shows the lineup as it was/) });
    // Fantrax refusing the execute, the old lineup shown: the same.
    const refused = playback({ previewChanges: changes, execError: "Too late" });
    expect(await setLineup(new FantraxClient(refused, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true, unchanged: true, reason: expect.stringMatching(/^Fantrax rejected the lineup: Too late; .*the re-read shows the lineup as it was/) });
    // The re-read failing too (one retry, then a second failure): unverified, as before.
    const blind = await setLineup(new FantraxClient(lostAnswer(true, () => new FantraxBrowserUnavailableError("ECONNREFUSED")), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(blind).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/the re-read failed twice/) });
    expect((blind as { unchanged?: boolean }).unchanged).toBeUndefined();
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

describe("setLineup's guards from the audit of Nov 2026", () => {
  const swap = [
    { slot: "BN", playerId: PETERSON },
    { slot: "G", playerId: TRENT },
  ];
  const changes = [{ scorerId: TRENT, text: "Reserve to Active" }, { scorerId: PETERSON, text: "Active to Reserve" }];
  const realPreviewMsg = recorded.exchanges[0].responseHead.match(/"mainMsg":"((?:[^"\\]|\\.)*)"/)![1];
  const mainMsg = JSON.parse(`"${realPreviewMsg}"`) as string;
  /** A playback whose preview and execute answers can be set whole. */
  const custom = (opts: { roster?: unknown; preview?: Record<string, unknown>; exec?: Record<string, unknown>; apply?: false }) => {
    let current = JSON.parse(JSON.stringify(opts.roster ?? rosterData));
    return new RecordedTransport({
      getTeamRosterInfo: () => current,
      confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => {
        if (data.confirm === true) return { fantasyResponse: { msgType: "CONFIRM", mainMsg, lineupChanges: changes, ...opts.preview } };
        if (opts.apply === false) return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] }, ...opts.exec };
        const fm = data.fieldMap as Record<string, { posId: string; stId: string }>;
        current = JSON.parse(JSON.stringify(current));
        for (const row of current.tables[0].rows) {
          const f = row.scorer && fm[row.scorer.scorerId];
          if (f) Object.assign(row, { posId: f.posId, statusId: f.stId });
        }
        return { fantasyResponse: { msgType: "CONFIRM", lineupChanges: [] }, ...opts.exec };
      },
    });
  };
  const writes = (t: RecordedTransport) => t.posts.map((p) => (p.body as { msgs: Array<{ method: string; data: { confirm?: boolean } }> }).msgs[0]!).filter((m) => m.method.startsWith("confirm"));
  /** The execute answer Fantrax really gave on Oct 21 2026 (the recording's second exchange). */
  const realExec = JSON.parse(recorded.exchanges[1].responseHead).responses[0].data as Record<string, unknown>;

  it("a normal save with Fantrax's real preview message and real execute answer is confirmed, with no warning", async () => {
    expect(previewPeriod(mainMsg)).toBe(2);
    expect(previewPeriod("Please confirm")).toBeUndefined();
    expect(previewPeriod(undefined)).toBeUndefined();
    const t = custom({ exec: realExec });
    const res = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap, period: 2, teamId: TEAM });
    expect(res).toMatchObject({ outcome: "confirmed", posted: true });
    expect((res as { warnings?: string[] }).warnings).toBeUndefined();
  });
  it("a preview naming another period is refused before the execute (audit BUG-093)", async () => {
    const t = custom({ preview: { mainMsg: mainMsg.replace("<b>2 (Oct 21, 2026)", "<b>3 (Oct 22, 2026)") } });
    const res = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap, period: 2 });
    expect(res).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/period 3, not the roster's period 2/) });
    expect(writes(t).map((m) => m.data.confirm)).toEqual([true]);
  });
  it("an execute that says it applied another period is settled by the re-read; illegal-roster messages ride on it (BUG-093, audit X-07)", async () => {
    const model = (realExec.textArray as { model: Record<string, unknown> }).model;
    const period3 = { textArray: { model: { ...model, rosterAdjustmentInfo: { ...(model.rosterAdjustmentInfo as object), rosterLimitPeriod: 3 } } } };
    // This period shows the lineup as it was: a failure that changed nothing here, so nothing is held.
    const other = custom({ exec: period3, apply: false });
    expect(await setLineup(new FantraxClient(other, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true, unchanged: true, reason: expect.stringMatching(/applied the change to period 3, not period 2; the re-read shows the lineup as it was/) });
    expect(other.posts.map((p) => (p.body as { msgs: Array<{ method: string }> }).msgs[0]!.method).at(-1)).toBe("getTeamRosterInfo");
    // This period shows every wanted slot after all: confirmed, with Fantrax's word as a warning.
    const shown = custom({ exec: period3 });
    expect(await setLineup(new FantraxClient(shown, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "confirmed", posted: true, warnings: [expect.stringMatching(/applied the change to period 3, not period 2, but the re-read shows every wanted slot/)] });
    const illegal = custom({ exec: { textArray: { model: { ...model, numIllegalRosterMsgs: 1, firstIllegalRosterPeriod: 5, illegalRosterMsgs: ["Too many players"] } } } });
    expect(await setLineup(new FantraxClient(illegal, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "confirmed", posted: true, warnings: ["Too many players (first illegal period 5)"] });
  });
  it("one too many on the bench (a 2-for-1 trade) does not stop the save of the others; any other error still does (audit O-03)", async () => {
    // Three of the G-League unit put on the reserve: ten on a nine-man bench, all six starting.
    const crowded = JSON.parse(JSON.stringify(rosterData));
    const minors = crowded.tables[0].rows.filter((r: { statusId?: string }) => r.statusId === "9").slice(0, 3);
    expect(minors).toHaveLength(3);
    for (const r of minors) r.statusId = "2";
    const crowdedRules = toRulesRoster(parseRosterInfo(crowded));
    expect(validateLineup(ruleset, crowdedRules.players, crowdedRules.lineup).filter((v) => v.severity === "error").map((v) => v.message)).toEqual(["Slot BN has 10 players; it holds 9."]);
    const t = custom({ roster: crowded });
    const res = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(res).toMatchObject({ outcome: "confirmed", posted: true });
    // A guard at C with the same crowding: refused before anything is sent.
    const bad = custom({ roster: crowded });
    expect(await setLineup(new FantraxClient(bad, LEAGUE, { allowWrites: true }), { ruleset, lineup: [{ slot: "C", playerId: BOGI }] })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not legal/) });
    expect(writes(bad)).toHaveLength(0);
  });
  it("a preview line without a player id is refused before the execute (audit BUG-111)", async () => {
    const t = custom({ preview: { lineupChanges: [...changes, { text: "Active to Reserve" }] } });
    const res = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(res).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/without a player id/) });
    expect(writes(t).map((m) => m.data.confirm)).toEqual([true]);
  });
  it("another team's roster is never written to (audit BUG-112)", async () => {
    expect(parseRosterInfo(rosterData).myTeamIds).toEqual([TEAM]);
    // The caller's own team id against the team displayed.
    const mine = custom({});
    expect(await setLineup(new FantraxClient(mine, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap, teamId: "z76sg6tsmo1jpsti" })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not Kyle's team/) });
    expect(writes(mine)).toEqual([]);
    // The answer's own list of the sign-in's teams against the team displayed.
    const foreign = JSON.parse(JSON.stringify(rosterData));
    foreign.displayedSelections.displayedFantasyTeamId = "z76sg6tsmo1jpsti";
    const theirs = custom({ roster: foreign });
    expect(await setLineup(new FantraxClient(theirs, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/not one of this sign-in's own teams/) });
    expect(writes(theirs)).toEqual([]);
    // An answer that lists no own teams is no information: the save goes through.
    const silent = JSON.parse(JSON.stringify(rosterData));
    delete silent.myTeamIds;
    expect(await setLineup(new FantraxClient(custom({ roster: silent }), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap, teamId: TEAM })).toMatchObject({ outcome: "confirmed", posted: true });
  });
  it("Fantrax busy or the browser dropping on the read or the preview is a not-sent error, never `failed` (audit BUG-115)", async () => {
    const answering = (n: number, how: { status: number } | Error) => {
      const inner = custom({});
      let k = 0;
      return { posts: inner.posts, post: async (url: string, body: unknown) => (++k !== n ? inner.post(url, body) : how instanceof Error ? Promise.reject(how) : { status: how.status, text: "busy", finalUrl: url }) };
    };
    for (const [n, how] of [
      [1, { status: 503 }],
      [1, { status: 429 }],
      [2, { status: 502 }],
      [1, new FantraxTransportError("Target page, context or browser has been closed")],
      [2, new FantraxTransportError("Target page, context or browser has been closed")],
    ] as const) {
      const t = answering(n, how);
      const err = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap }).then(() => undefined, (e: unknown) => e);
      expect(err, `post ${n}`).toBeInstanceOf(FantraxBrowserUnavailableError);
      expect(nothingSent(err)).toBe(true);
      expect(t.posts.map((p) => (p.body as { msgs: Array<{ data: { confirm?: boolean }; method: string }> }).msgs[0]!).filter((m) => m.method.startsWith("confirm") && m.data.confirm !== true)).toEqual([]);
    }
    // Other answers keep their meaning: a 400 on the read is a failure; a 503 or a dropped browser on the execute is an unverified post.
    expect(await setLineup(new FantraxClient(answering(1, { status: 400 }), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: false });
    expect(await setLineup(new FantraxClient(answering(3, { status: 503 }), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true });
    expect(await setLineup(new FantraxClient(answering(3, new FantraxTransportError("closed")), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true });
  });
  it("a preview moving the right players the wrong way is refused before the execute; words it does not know refuse nothing", async () => {
    // Trent to the bench and Peterson to a slot: the same two ids, the opposite moves.
    const inverted = custom({ preview: { lineupChanges: [{ scorerId: TRENT, text: "Active to Reserve" }, { scorerId: PETERSON, text: "Reserve to Active" }] } });
    const res = await setLineup(new FantraxClient(inverted, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
    expect(res).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/moves a player somewhere other than wanted; nothing was sent/) });
    expect(writes(inverted).map((m) => m.data.confirm)).toEqual([true]);
    // A named slot that is not the wanted one ("Flex to Guard" is the recording's own wording).
    const toFlex = custom({ preview: { lineupChanges: [{ scorerId: TRENT, text: "Reserve to Flex" }, { scorerId: PETERSON, text: "Active to Reserve" }] } });
    expect(await setLineup(new FantraxClient(toFlex, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: false });
    // Every line of the real preview of Oct 21 2026 allows the slot its fieldMap sent the player to.
    const realLines = JSON.parse(recorded.exchanges[0].responseHead.replace(/("scorerMap":).*$/s, '$1{}}}}]}')).responses[0].data.fantasyResponse.lineupChanges as Array<{ scorerId: string; text: string }>;
    const sent = recorded.exchanges[0].request.msgs[0].data.fieldMap as Record<string, { posId: string; stId: string }>;
    expect(realLines).toHaveLength(5);
    for (const l of realLines) expect([l.text, previewDestination(l.text)]).toEqual([l.text, expect.arrayContaining([sent[l.scorerId]!.stId === "2" ? "BN" : POSITION_IDS[sent[l.scorerId]!.posId]!])]);
    for (const text of ["Reserve to Guard", "Reserve to Starter", "moved", ""]) {
      const t = custom({ preview: { lineupChanges: [{ scorerId: TRENT, text }, { scorerId: PETERSON, text: "Active to Reserve" }] } });
      expect([text, await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })]).toMatchObject([text, { outcome: "confirmed", posted: true }]);
    }
  });
  it("an empty (null) preview or execute answer is a result, never a throw after the write (needs-confirmation 2)", async () => {
    const answers = (preview: unknown, exec: unknown) =>
      new RecordedTransport({ getTeamRosterInfo: () => rosterData, confirmOrExecuteTeamRosterChanges: (data: Record<string, unknown>) => (data.confirm === true ? preview : exec) });
    expect(await setLineup(new FantraxClient(answers(null, null), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: false, reason: expect.stringMatching(/preview/) });
    const okPreview = { fantasyResponse: { msgType: "CONFIRM", mainMsg, lineupChanges: changes } };
    expect(await setLineup(new FantraxClient(answers(okPreview, null), LEAGUE, { allowWrites: true }), { ruleset, lineup: swap })).toMatchObject({ outcome: "failed", posted: true, reason: expect.stringMatching(/re-read does not show every wanted slot/) });
  });
  it("the re-read must show the same team and period as the read before, or nothing is confirmed (needs-confirmation 2)", async () => {
    for (const [what, patch] of [
      ["period", (d: { displayedSelections: Record<string, unknown> }) => void (d.displayedSelections.displayedPeriod = 3)],
      ["team", (d: { displayedSelections: Record<string, unknown> }) => void (d.displayedSelections.displayedFantasyTeamId = "z76sg6tsmo1jpsti")],
    ] as const) {
      const inner = custom({});
      let reads = 0;
      const t = {
        posts: inner.posts,
        post: async (url: string, body: unknown) => {
          const r = await inner.post(url, body);
          const method = (body as { msgs: Array<{ method: string }> }).msgs[0]!.method;
          if (method !== "getTeamRosterInfo" || ++reads < 2) return r;
          const json = JSON.parse(r.text);
          patch(json.responses[0].data);
          return { ...r, text: JSON.stringify(json) };
        },
      };
      const res = await setLineup(new FantraxClient(t, LEAGUE, { allowWrites: true }), { ruleset, lineup: swap });
      expect([what, res]).toMatchObject([what, { outcome: "failed", posted: true, reason: expect.stringMatching(/re-read shows/) }]);
    }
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
  it("pins the league and adminMode: false inside every write, whatever the caller's data says (audit S-07)", async () => {
    const t = new RecordedTransport({ confirmOrExecuteTeamRosterChanges: {}, getTeamRosterInfo: {} });
    const rw = new FantraxClient(t, LEAGUE, { allowWrites: true });
    await expect(rw.call("confirmOrExecuteTeamRosterChanges", { adminMode: true })).rejects.toThrow(ForbiddenMethodError);
    await expect(rw.call("confirmOrExecuteTeamRosterChanges", { leagueId: "someoneelses" })).rejects.toThrow(ForbiddenMethodError);
    await expect(rw.call("getTeamRosterInfo", { leagueId: "someoneelses" })).rejects.toThrow(ForbiddenMethodError);
    expect(t.posts).toEqual([]);
    await rw.call("confirmOrExecuteTeamRosterChanges", { fantasyTeamId: "t" });
    await rw.call("getTeamRosterInfo", { leagueId: LEAGUE });
    const sent = t.posts.map((p) => (p.body as { msgs: Array<{ data: Record<string, unknown> }> }).msgs[0]!.data);
    expect(sent[0]).toEqual({ fantasyTeamId: "t", leagueId: LEAGUE, adminMode: false });
    expect(sent[1]).toEqual({ leagueId: LEAGUE });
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

describe("a signed-out page error", () => {
  it("is recognised with spaces or underscores, and an ordinary error is not (audit, Dec 1 2026)", async () => {
    const { isSignedOut } = await import("../src/api");
    for (const t of ["WARNING_NOT_LOGGED_IN You must be logged in to view this page", "NOT_LOGGED_IN", "Please log in", "You are not logged in", "Sign in to continue", "SESSION_EXPIRED"]) expect(isSignedOut(t), t).toBe(true);
    for (const t of ["INVALID_REQUEST The roster period is closed", "LEAGUE_NOT_FOUND", "undefined Too many requests"]) expect(isSignedOut(t), t).toBe(false);
  });

  it("matches the sign-in markers as whole words only (audit B-25)", async () => {
    const { isSignedOut } = await import("../src/api");
    for (const t of ["Error assigning players", "Player is re-signing", "Designing", "ROSTER_ERROR Assigning Trent to G failed", "Blogging in progress", "Catalog index missing"]) expect(isSignedOut(t), t).toBe(false);
    for (const t of ["You are not authorized", "Unauthorized", "Your session expired", "You have been signed-in elsewhere: sign in again", "login required", "NOT_SIGNED_IN"]) expect(isSignedOut(t), t).toBe(true);
  });
});
