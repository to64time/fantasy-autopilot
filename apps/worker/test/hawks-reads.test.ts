/**
 * The Hawks' reads without the network: the salary read from Kyle's real My Team page, a trade partner's roster
 * through a recorded Fantrax transport, and the ways a read fails (no cookie, a sign-in page, Fantrax answering for
 * another team), each closing its request with the reason.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FantraxClient, RecordedTransport } from "@fa/connector-fantrax";
import { FodsBrowserUnavailableError, type FodsRemoteBrowser, FodsSignInRefusedError, LoginRequiredError, MY_TEAM_URL, PICK_LEDGER_URL, type PickLedgerPage, ROSTERS_URL, RecordedBrowser, capTableUrl } from "@fa/connector-fods";
import { exceptions, leagues, openExceptions, recentReadRequests, requestRead, snapshots, validTaskToken } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { latestNbaDepth, latestNbaInjuries, type NbaPlayerGame, parseCsv, parseNbaDepthCharts, parseNbaInjuries, parseNbaPlayerBox, parseNbaRosters, parseNbaSchedule, parseParquet } from "@fa/ingest";
import { eq } from "drizzle-orm";
import type { FantraxSession, HawksSources } from "../src/lib/hawks";
import { type CapTablesSnapshot, FODS_PAGE_KIND, PICK_LEDGER_KIND, captureLeague, MissingFodsCookieError, capTablePages, fodsCapturePath, scrubCapturedPage, type ReadDeps, armReadToken, fodsLogin, openFods, readCapTables, readHawksCap, readFailure, readHawksPickLedger, readRequestIdOf, runReadRequest, slimHtml, startStaleReads } from "../src/lib/hawks-reads";

const root = new URL("../../../", import.meta.url).pathname;
const fx = (p: string) => readFileSync(root + p, "utf8");
const myTeam = fx("fixtures/hawks/fods/my-team-2026-10-20.html");
const myTeamShort = fx("fixtures/hawks/fods/my-team-2026-10-20-cut-short.html");
const southeast = fx("fixtures/hawks/fods/rosters-2026-10-30-southeast.html");
const capTable = fx("fixtures/hawks/fods/cap-table-hawks-2026-11-21.html");
const rosterData = JSON.parse(fx("fixtures/hawks/fantrax/team-roster-2026-10-21.json")).responses[0].data;
const now = new Date("2026-10-27T21:00:00Z");

async function sources(): Promise<HawksSources> {
  const box = parseNbaPlayerBox(parseCsv(fx("fixtures/ingest/nba/player-box-2027-2026-10-20.csv")));
  const history = new Map<string, NbaPlayerGame[]>();
  for (const g of box) history.set(g.athleteId, [...(history.get(g.athleteId) ?? []), g]);
  return {
    schedule: parseNbaSchedule(parseCsv(fx("fixtures/ingest/nba/schedule-2027-oct20-nov02.csv"))),
    espnRosters: parseNbaRosters(parseCsv(fx("fixtures/ingest/nba/rosters-2027-sample.csv"))),
    history,
    injuries: latestNbaInjuries(parseNbaInjuries(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/injuries-2027-2026-10-20.parquet"))))),
    depth: latestNbaDepth(parseNbaDepthCharts(await parseParquet(new Uint8Array(readFileSync(root + "fixtures/ingest/nba/depthcharts-2027-2026-10-20.parquet"))))),
    fetchedAt: new Date("2026-10-21T14:00:00Z"),
  };
}

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values([{ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" }]);
  return h;
}

function fantrax(): { session: () => FantraxSession; closes: () => number } {
  let closes = 0;
  const transport = new RecordedTransport({ getTeamRosterInfo: rosterData });
  return { session: () => ({ client: new FantraxClient(transport, "42tulb4qmo1jpsta"), close: async () => void closes++, connections: () => 1 }), closes: () => closes };
}

const fods = (pages: Record<string, string>) => () => Object.assign(new RecordedBrowser(pages), { close: async () => undefined });

function deps(over: Partial<ReadDeps> = {}): ReadDeps & { pushes: string[] } {
  const pushes: string[] = [];
  return { now: () => now, openFods: fods({ [MY_TEAM_URL]: myTeam }), openFantrax: fantrax().session, sources, notify: async (t) => void pushes.push(t), pushes, ...over };
}

describe("FODS's pick ledger, read with the salaries (Dec 21 2026)", () => {
  const ledger = fx("fixtures/hawks/fods/pick-ledger-2026-12-21-rebuilt.html");

  it("saves the parsed ledger as one snapshot and says what it holds", async () => {
    const { db, close } = await setup();
    const note = await readHawksPickLedger(db, { fods: new RecordedBrowser({ [PICK_LEDGER_URL]: ledger }), date: "2026-12-22" });
    expect(note).toMatch(/^pick ledger: \d+ picks, 8 encumbrances$/);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, PICK_LEDGER_KIND));
    const page = (snap!.payload as { page: PickLedgerPage }).page;
    expect(page.encumbrances).toBe(8);
    expect(page.picks.find((p) => p.year === 2029 && p.round === 1 && p.from === "POR")).toMatchObject({ protected: true });
    await close();
  });

  it("a page that does not check out is kept slimmed with the reason, and never stops the salary read", async () => {
    const { db, close } = await setup();
    const note = await readHawksPickLedger(db, { fods: new RecordedBrowser({ [PICK_LEDGER_URL]: "<html><body><h1>Pick Ledger</h1><script>var token = 1;</script></body></html>" }), date: "2026-12-22" });
    expect(note).toMatch(/^pick ledger not used \(/);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, PICK_LEDGER_KIND));
    const kept = snap!.payload as { error: string; html: string };
    expect(kept.error).toBeTruthy();
    expect(kept.html).not.toContain("var token");
    // A browser that fails outright: a note, nothing thrown, nothing saved.
    const failing = { get: async () => { throw new Error("socket hang up"); } } as never;
    expect(await readHawksPickLedger(db, { fods: failing, date: "2026-12-23" })).toMatch(/^pick ledger failed \(/);
    await close();
  });
});

describe("the salary read", () => {
  it("archives My Team and the Rosters page (raw while its parser is unverified) and closes the request", async () => {
    const { db, close } = await setup();
    const rosters = `<html><body><h2>Boston Celtics</h2><table class="tc-table"><thead><tr><th>Player</th><th>'26-'27</th></tr></thead><tbody><tr><td><a href="/nba/player/00000000-0000-0000-0000-000000000001">Jayson Tatum</a></td><td><span class="tc-tag">F</span></td><td>$54,126,450</td></tr></tbody></table><script>var x = 1;</script></body></html>`;
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now });
    const r = await runReadRequest(db, request.id, deps({ openFods: fods({ [MY_TEAM_URL]: myTeam, [ROSTERS_URL]: rosters }) }));
    expect(r.status).toBe("done");
    expect(r.note).toMatch(/payroll \$199\.447M, 17 contracts, billing needed\); Rosters page: 1 franchises/);
    const snaps = await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"));
    const mine = snaps.find((s) => s.kind === "fods-my-team")!.payload as { page: { payroll: number; picks: unknown[] } };
    expect(mine.page.payroll).toBe(199_446_757);
    expect(mine.page.picks).toHaveLength(33);
    const ros = snaps.find((s) => s.kind === "fods-rosters")!.payload as { verified: boolean; page: { teams: Array<{ name: string }> }; html?: string };
    expect(ros.verified).toBe(false);
    expect(ros.page.teams.map((t) => t.name)).toEqual(["Boston Celtics"]);
    expect(ros.html).toContain("Jayson Tatum");
    expect(ros.html).not.toContain("var x");
    expect((await recentReadRequests(db, "hawks"))[0]).toMatchObject({ status: "done" });
    await close();
  });

  it("refuses a My Team page that comes back short twice: nothing saved over the last good read, the page kept (Nov 22 2026)", async () => {
    const { db, close } = await setup();
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "schedule:hawks-cap", now });
    const d = deps({ openFods: fods({ [MY_TEAM_URL]: myTeamShort, [ROSTERS_URL]: southeast }) });
    const r = await runReadRequest(db, request.id, d);
    expect(r.status).toBe("failed");
    expect(r.note).toMatch(/My Team page came back incomplete, so the salaries and the contracts board keep the last good read\. My Team does not check out \(15-MAN ROSTER: 1 player rows read, the meter says 13; G-LEAGUE: 0 player rows read, the meter says 4\), on two loads in a row/);
    const snaps = await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"));
    expect(snaps.map((x) => x.kind)).toEqual(["fods-my-team-refused"]);
    const kept = snaps[0]!.payload as { problem: string; html: string };
    expect(kept.problem).toMatch(/15-MAN ROSTER/);
    expect(kept.html).toContain("Isaiah Jackson");
    // Kyle hears it once (audit BUG-177), and it holds nothing: the lineup jobs never see it.
    expect(d.pushes).toEqual(["Hawks: the FODS salary read failed"]);
    expect(await openExceptions(db, "hawks")).toEqual([]);
    expect((await recentReadRequests(db, "hawks"))[0]).toMatchObject({ status: "failed" });
    await close();
  });

  it("a failed salary read that is not a sign-in raises one non-blocking exception, pushed once while open, closed by the next good read (audit BUG-177)", async () => {
    const { db, close } = await setup();
    const sent: Array<{ title: string; body: string; kind?: string; path?: string }> = [];
    const notify: ReadDeps["notify"] = async (title, body, about) => void sent.push({ title, body, ...about });
    const run = async (at: number, openFods: ReadDeps["openFods"]) => {
      const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "schedule:hawks-cap", now: new Date(now.getTime() + at) });
      return runReadRequest(db, request.id, deps({ openFods, notify, now: () => new Date(now.getTime() + at) }));
    };
    const short = fods({ [MY_TEAM_URL]: myTeamShort, [ROSTERS_URL]: southeast });
    expect((await run(0, short)).status).toBe("failed");
    // Another reason the next night (Browserless down): the same open exception, no second push.
    const down = () => Object.assign(new RecordedBrowser({}), { get: async () => { throw new FodsBrowserUnavailableError("429 too many sessions"); }, close: async () => undefined });
    expect((await run(86_400_000, down)).status).toBe("failed");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ title: "Hawks: the FODS salary read failed", kind: "fods-read-failed", path: "/l/hawks/cap" });
    expect(sent[0]!.body).toMatch(/My Team page came back incomplete/);
    const open = await db.select().from(exceptions).where(eq(exceptions.kind, "fods-read-failed"));
    expect(open.map((e) => [e.status, e.blocks])).toEqual([["open", false]]);
    // A sign-in stop is its own exception, not this one.
    const signIn = () => Object.assign(new RecordedBrowser({}), { get: async () => { throw new LoginRequiredError("https://frontofficedynastysports.com/login"); }, close: async () => undefined });
    await run(2 * 86_400_000, signIn);
    expect((await db.select().from(exceptions).where(eq(exceptions.kind, "fods-read-failed"))).length).toBe(1);
    // A Fantrax read failing is not a FODS read.
    const { request: team } = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "../admin", by: "kyle:site", now });
    await runReadRequest(db, team.id, deps({ notify }));
    expect(sent.filter((p) => p.kind === "fods-read-failed")).toHaveLength(1);
    // The next good read closes it by itself.
    const ok = await run(3 * 86_400_000, fods({ [MY_TEAM_URL]: myTeam }));
    expect(ok.status).toBe("done");
    expect(ok.note).toMatch(/closed 1 failed FODS read exception\(s\)/);
    expect((await db.select().from(exceptions).where(eq(exceptions.kind, "fods-read-failed"))).map((e) => e.status)).toEqual(["resolved"]);
    await close();
  });

  it("takes Kyle's contracts from the Hawks cap table when My Team serves 1 row of 13, and says so", async () => {
    const { db, close } = await setup();
    // A whole read the night before (33 picks), then My Team serving 1 row and no picks.
    await readHawksCap(db, { fods: fods({ [MY_TEAM_URL]: myTeam, [ROSTERS_URL]: southeast })(), now: new Date(now.getTime() - 86_400_000) });
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now });
    const r = await runReadRequest(db, request.id, deps({ openFods: fods({ [MY_TEAM_URL]: myTeamShort, [ROSTERS_URL]: southeast, [capTableUrl("11111111-1111-1111-1111-aaaaaaaa0011")]: capTable }) }));
    expect(r.status).toBe("done");
    expect(r.note).toMatch(/My Team read \(payroll \$199\.447M, 17 contracts from the Atlanta Hawks cap table \(My Team does not check out \(15-MAN ROSTER: 1 player rows read/);
    const snaps = await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"));
    const mine = snaps.filter((x) => x.kind === "fods-my-team").sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime())[0]!.payload as { page: { units: Array<{ contracts: unknown[] }>; picks: unknown[] }; from?: string; problem?: string; picksFrom?: string };
    expect(mine.from).toBe("cap-table");
    expect(mine.page.picks).toHaveLength(33);
    expect(mine.picksFrom).toBeDefined();
    expect(mine.problem).toMatch(/15-MAN ROSTER/);
    expect(mine.page.units.flatMap((u) => u.contracts)).toHaveLength(17);
    expect(snaps.some((x) => x.kind === "fods-my-team-refused")).toBe(false);
    await close();
  });

  it("carried picks keep the date they were really read, night after night (audit BUG-175); a My Team that checks out but lists none carries them too (BUG-174)", async () => {
    const { db, close } = await setup();
    /** A read whose pages are stamped `at`. */
    const at = (pages: Record<string, string>, when: string) => {
      const b = new RecordedBrowser(pages);
      return { get: async (u: string) => ({ ...(await b.get(u)), fetchedAt: new Date(when) }), postJson: (u: string, body: unknown) => b.postJson(u, body) };
    };
    const standIn = { [MY_TEAM_URL]: myTeamShort, [ROSTERS_URL]: southeast, [capTableUrl("11111111-1111-1111-1111-aaaaaaaa0011")]: capTable };
    const noPicks = myTeam.replace('<th style="width: 90px;">Draft', '<th style="width: 90px;">Pick list moved');
    await readHawksCap(db, { fods: at({ [MY_TEAM_URL]: myTeam, [ROSTERS_URL]: southeast }, "2026-11-21T06:40:00Z"), now: new Date("2026-11-21T06:40:00Z") });
    await readHawksCap(db, { fods: at(standIn, "2026-11-22T06:40:00Z"), now: new Date("2026-11-22T06:40:00Z") });
    await readHawksCap(db, { fods: at(standIn, "2026-11-23T06:40:00Z"), now: new Date("2026-11-23T06:40:00Z") });
    await readHawksCap(db, { fods: at({ [MY_TEAM_URL]: noPicks, [ROSTERS_URL]: southeast }, "2026-11-24T06:40:00Z"), now: new Date("2026-11-24T06:40:00Z") });
    const reads = (await db.select().from(snapshots).where(eq(snapshots.kind, "fods-my-team")))
      .sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime())
      .map((s) => s.payload as { page: { picks: unknown[] }; from?: string; picksFrom?: string });
    expect(reads.map((r) => [r.from ?? "my-team", r.page.picks.length, r.picksFrom])).toEqual([
      ["my-team", 33, undefined],
      ["cap-table", 33, "2026-11-21T06:40:00.000Z"],
      ["cap-table", 33, "2026-11-21T06:40:00.000Z"],
      ["my-team", 33, "2026-11-21T06:40:00.000Z"],
    ]);
    await close();
  });

  it("the real League Index cards check out: verified, the raw page kept once a week, not every night", async () => {
    const { db, close } = await setup();
    const franchises = ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"];
    const read = (at: Date) => readHawksCap(db, { fods: fods({ [MY_TEAM_URL]: myTeam, [ROSTERS_URL]: southeast })(), now: at, franchises });
    expect(await read(now)).toMatch(/Rosters page: 5 franchises;/);
    await read(new Date(now.getTime() + 86_400_000));
    const ros = (await db.select().from(snapshots).where(eq(snapshots.kind, "fods-rosters"))).map((s) => s.payload as { verified: boolean; page: { teams: Array<{ name: string; payroll: number }> }; html?: string });
    expect(ros.map((r) => [r.verified, r.page.teams.length, !!r.html])).toEqual([[true, 5, true], [true, 5, false]]);
    expect(ros[0]!.page.teams[0]).toMatchObject({ name: "Atlanta Hawks", payroll: 199_446_757 });
    await close();
  });

  it("reads every team's cap table once a month, the Hawks' own too, and keeps the raw page of each that does not check out", async () => {
    const { db, close } = await setup();
    const franchises = ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"];
    const blank = "<html><body><main>a cap table this reader does not know yet</main></body></html>";
    const pages: Record<string, string> = { [MY_TEAM_URL]: myTeam, [ROSTERS_URL]: southeast };
    for (const n of [11, 12, 13, 14, 15]) pages[capTableUrl(`11111111-1111-1111-1111-aaaaaaaa00${n}`)] = n === 11 ? capTable : blank;
    const read = (at: Date) => readHawksCap(db, { fods: fods(pages)(), now: at, franchises });
    expect(await read(now)).toMatch(/cap tables: 5 of 5 loaded, 1 check out \(next in 30 days\)/);
    expect(await read(new Date(now.getTime() + 86_400_000))).toMatch(/cap tables not due/);
    expect(await read(new Date(now.getTime() + 31 * 86_400_000))).toMatch(/cap tables: 5 of 5 loaded/);
    const snaps = (await db.select().from(snapshots).where(eq(snapshots.kind, "fods-cap-tables"))).map((s) => s.payload as CapTablesSnapshot);
    expect(snaps).toHaveLength(2);
    const atl = snaps[0]!.teams.find((t) => t.name === "Atlanta Hawks")!;
    expect(atl.error).toBeUndefined();
    expect(atl.page?.payroll).toBe(199_446_757);
    expect(atl.page?.units.map((u) => u.unit)).toEqual(["active", "g-league"]);
    expect(atl.page?.check?.ok).toBe(true);
    expect(snaps[0]!.teams.find((t) => t.name === "Miami Heat")!.error).toMatch(/no roster units/);
    // Only the four pages that do not check out are kept; the read is not verified while one fails.
    expect(Object.keys(snaps[0]!.html!).sort()).toEqual([12, 13, 14, 15].map((n) => `11111111-1111-1111-1111-aaaaaaaa00${n}`));
    expect(snaps[0]!.verified).toBe(false);
    await close();
  });

  it("reads an earlier snapshot's kept pages again (the Nov 21 read kept every page and parsed none)", () => {
    const id = "11111111-1111-1111-1111-aaaaaaaa0011";
    const old: CapTablesSnapshot = {
      teams: [{ name: "Atlanta Hawks", teamId: id, at: "2026-11-22T02:48:00.000Z", page: { team: "Boston Celtics Cap Table", seasons: [], space: {}, tradeRestrictions: [], capacity: {}, units: [], picks: [] }, error: "no roster units on the cap table page (unverified parser: check the archived page)" }, { name: "Miami Heat", teamId: "mia", error: "FODS answered 404 for the cap table" }],
      loaded: 1,
      of: 2,
      verified: false,
      html: { [id]: slimHtml(capTable) },
    };
    const [atl, mia] = capTablePages(old);
    expect(atl!.error).toBeUndefined();
    expect(atl!.page).toMatchObject({ team: "Atlanta Hawks", payroll: 199_446_757, check: { ok: true, contracts: 17 } });
    expect(mia).toEqual(old.teams[1]);
  });

  it("a cap-table pass with pages missing or out of time is noted per team and tried again the next night", async () => {
    const { db, close } = await setup();
    const franchises = ["Atlanta Hawks", "Charlotte Hornets", "Miami Heat", "Orlando Magic", "Washington Wizards"];
    const pages: Record<string, string> = { [MY_TEAM_URL]: myTeam, [ROSTERS_URL]: southeast, [capTableUrl("11111111-1111-1111-1111-aaaaaaaa0011")]: capTable };
    let t = 0;
    const clock = () => (t += 40_000);
    expect(await readHawksCap(db, { fods: fods(pages)(), now, franchises, clock })).toMatch(/cap tables: 1 of 5 loaded, 1 check out \(tried again next night\)/);
    const [snap] = (await db.select().from(snapshots).where(eq(snapshots.kind, "fods-cap-tables"))).map((s) => s.payload as CapTablesSnapshot);
    expect(snap!.teams.map((x) => x.error ?? "ok")).toEqual(["ok", "FODS answered 404 for the cap table", "FODS answered 404 for the cap table", "not read: the pass ran out of time", "not read: the pass ran out of time"]);
    expect(await readHawksCap(db, { fods: fods(pages)(), now: new Date(now.getTime() + 86_400_000), franchises })).toMatch(/cap tables: 1 of 5 loaded/);
    await close();
  });

  it("a sign-in stop in the cap-table pass stops the pass, whichever sign-in error it is (audit BUG-173)", async () => {
    const { db, close } = await setup();
    const teams = [11, 12, 13].map((n) => ({ name: `Team ${n}`, teamId: `11111111-1111-1111-1111-aaaaaaaa00${n}` })) as unknown as Parameters<typeof readCapTables>[1]["teams"];
    let loads = 0;
    const browser = Object.assign(new RecordedBrowser({}), {
      get: async () => {
        loads++;
        throw new FodsSignInRefusedError("FODS showed its sign-in page again");
      },
    });
    expect(await readCapTables(db, { fods: browser, now, teams })).toMatch(/cap tables: 0 of 3 loaded/);
    expect(loads).toBe(1);
    const [snap] = (await db.select().from(snapshots).where(eq(snapshots.kind, "fods-cap-tables"))).map((s) => s.payload as CapTablesSnapshot);
    expect(snap!.teams.slice(1).map((t) => t.error)).toEqual(["not read: FODS asked for a sign-in", "not read: FODS asked for a sign-in"]);
    await close();
  });

  it("a missing cookie or a FODS sign-in fails the read and raises one non-blocking exception, pushed once", async () => {
    const { db, close } = await setup();
    const d = deps({ openFods: () => { throw new MissingFodsCookieError(); } });
    const a = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now });
    expect((await runReadRequest(db, a.request.id, d)).note).toMatch(/No FODS login on Trigger.dev/);
    const login = deps({ openFods: () => Object.assign(new RecordedBrowser({}), { get: async () => { throw new LoginRequiredError("https://frontofficedynastysports.com/login"); }, close: async () => undefined }) });
    const b = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now: new Date(now.getTime() + 60_000) });
    expect((await runReadRequest(db, b.request.id, login)).note).toMatch(/FODS asked for a sign-in/);
    // the same failure again (the next night): no second exception, no second push
    const c = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "schedule:hawks-cap", now: new Date(now.getTime() + 120_000) });
    await runReadRequest(db, c.request.id, d);
    expect(d.pushes).toEqual(["Hawks: FODS needs a sign-in"]);
    const raised = await db.select().from(exceptions).where(eq(exceptions.kind, "fods-login-required"));
    expect(raised.map((e) => e.blocks)).toEqual([false, false]);
    // non-blocking: the lineup jobs, which stop on open blocking exceptions, do not see them
    expect((await openExceptions(db, "hawks")).filter((e) => e.kind === "fods-login-required")).toEqual([]);
    // a fresh cookie: the next read that gets in closes the exception by itself
    const ok = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "schedule:hawks-cap", now: new Date(now.getTime() + 180_000) });
    const r = await runReadRequest(db, ok.request.id, deps());
    expect(r.status).toBe("done");
    expect(r.note).toMatch(/closed 2 FODS sign-in exception\(s\)$/);
    const after = await db.select().from(exceptions).where(eq(exceptions.kind, "fods-login-required"));
    expect(after.map((e) => e.status)).toEqual(["resolved", "resolved"]);
    await close();
  });
});

describe("Kyle's stored FODS login (Nov 21 2026)", () => {
  it("is read from FODS_USERNAME and FODS_PASSWORD, both or nothing; a cookie alone still opens FODS", () => {
    expect(fodsLogin({ FODS_USERNAME: " kyle ", FODS_PASSWORD: "pw" })).toEqual({ username: "kyle", password: "pw" });
    expect(fodsLogin({ FODS_USERNAME: "kyle" })).toBeUndefined();
    expect(fodsLogin({ FODS_PASSWORD: "pw" })).toBeUndefined();
    const connect = async () => {
      throw new Error("not opened in this test");
    };
    expect(() => openFods({ connect, env: {} })).toThrow(MissingFodsCookieError);
    expect(() => openFods({ connect, env: { FODS_USERNAME: "kyle", FODS_PASSWORD: "pw" } })).not.toThrow();
    expect(() => openFods({ connect, env: { FODS_COOKIE: "sessionid=1" } })).not.toThrow();
  });

  /** A Browserless stand-in whose FODS bounces My Team to its sign-in form, and whose `fill` fails as Playwright's does: the call log repeats the value. */
  function unfillableFods(): FodsRemoteBrowser {
    const login = "https://frontofficedynastysports.com/login?next=%2Fnba%2Fmy-team";
    const form = '<form method="post"><input type="text" name="username"><input type="password" name="password"><button type="submit">Sign in</button></form>';
    return {
      newContext: async () => ({
        addCookies: async () => undefined,
        cookies: async () => [],
        newPage: async () => ({
          goto: async () => ({ status: () => 200 }),
          url: () => login,
          content: async () => form,
          fill: async (selector: string, value: string) => {
            throw new Error(`page.fill: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator('${selector}')\n  -   fill("${value}")`);
          },
          click: async () => undefined,
          press: async () => undefined,
          check: async () => undefined,
          waitForURL: async () => undefined,
        }),
      }),
      close: async () => undefined,
    };
  }
  const secret = { FODS_USERNAME: "fake-user-zq1", FODS_PASSWORD: "fake-pass-zq2" };

  it("a sign-in form that cannot be filled never puts the login in the read request's note (audit BUG-159)", async () => {
    const { db, close } = await setup();
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "schedule:hawks-cap", now });
    const d = deps({ openFods: () => openFods({ connect: async () => unfillableFods(), env: secret }) });
    const r = await runReadRequest(db, request.id, d);
    expect(r.status).toBe("failed");
    expect(r.note).toMatch(/the sign-in form could not be filled or sent/);
    const [stored] = await recentReadRequests(db, "hawks");
    const raised = await db.select().from(exceptions);
    for (const text of [r.note, stored!.note ?? "", ...raised.map((e) => e.message)]) {
      expect(text).not.toContain(secret.FODS_USERNAME);
      expect(text).not.toContain(secret.FODS_PASSWORD);
    }
    await close();
  });

  it("any other failure has the stored login cut out of its note too (audit BUG-159)", async () => {
    const leak = new Error('page.press: Timeout 15000ms exceeded.\nCall log:\n  -   fill("fake-pass-zq2") as fake-user-zq1');
    const login = { username: secret.FODS_USERNAME, password: secret.FODS_PASSWORD };
    expect(readFailure(leak, login).note).toBe('page.press: Timeout 15000ms exceeded.\nCall log:\n  -   fill("[FODS login]") as [FODS login]');
    const { db, close } = await setup();
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now });
    const d = deps({ login, openFods: () => Object.assign(new RecordedBrowser({}), { get: async () => { throw new Error('page.fill: fill("fake-pass-zq2")'); }, close: async () => undefined }) });
    const r = await runReadRequest(db, request.id, d);
    expect(r.note).toBe('page.fill: fill("[FODS login]")');
    expect((await recentReadRequests(db, "hawks"))[0]!.note).toBe('page.fill: fill("[FODS login]")');
    await close();
  });

  it("a refused login is a sign-in exception that names the stored login, never the password", () => {
    const f = readFailure(new FodsSignInRefusedError("FODS showed its sign-in page again"));
    expect(f.fodsSignIn).toBe(true);
    expect(f.note).toMatch(/did not accept the stored login/);
    expect(f.note).toMatch(/FODS_USERNAME \/ FODS_PASSWORD/);
  });
});

describe("a trade partner's roster", () => {
  it("reads the team from Fantrax, closes the connection before the sources load, and stores its values", async () => {
    const { db, close } = await setup();
    const f = fantrax();
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "ey8ec4urmo1jpsti", by: "kyle:site", now });
    const r = await runReadRequest(db, request.id, deps({ openFantrax: f.session }));
    expect(r.status).toBe("done");
    expect(r.note).toMatch(/^Atlanta Hawks: \d+ players valued/);
    expect(f.closes()).toBe(1);
    const snaps = await db.select().from(snapshots).where(eq(snapshots.leagueId, "hawks"));
    expect((snaps.find((s) => s.kind === "fantrax-roster")!.payload as { read: string }).read).toBe("trade");
    const values = snaps.find((s) => s.kind === "hawks-team-values")!.payload as { teamId: string; ros: unknown[]; teams: unknown[] };
    expect(values.teamId).toBe("ey8ec4urmo1jpsti");
    expect(values.ros.length).toBeGreaterThan(10);
    expect(values.teams).toHaveLength(30);
    await close();
  });

  it("fails, without values, when Fantrax answers for another team or the id is not a team id", async () => {
    const { db, close } = await setup();
    const a = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "n506h542mo1jpstj", by: "kyle:site", now });
    expect((await runReadRequest(db, a.request.id, deps())).note).toMatch(/ignored teamId n506h542mo1jpstj/);
    const b = await requestRead(db, { leagueId: "hawks", kind: "fantrax-team", target: "../admin", by: "kyle:site", now });
    expect((await runReadRequest(db, b.request.id, deps())).note).toMatch(/not a Fantrax team id/);
    expect((await db.select().from(snapshots).where(eq(snapshots.kind, "hawks-team-values"))).length).toBe(0);
    // a request runs once
    expect((await runReadRequest(db, a.request.id, deps())).status).toBe("skipped");
    await close();
  });
});

describe("a FODS page kept whole (Dec 7 2026, for the G-League drop)", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const waive = `<html><head><meta name="csrf-token" content="sess-abc"></head><body><p>Signed in as kyle-fods</p>
<form method="POST" action="/nba/waive"><input type="hidden" name="csrf_token" value="sess-abc"><input type="hidden" name="player" value="${id}">
<select name="stretch"><option value="0">No stretch</option></select><button>Waive</button></form></body></html>`;

  it("keeps the page with its forms, the session's token and the stored login cut, and closes the request", async () => {
    const { db, close } = await setup();
    const path = `/nba/waive?player=${id}`;
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-page", target: path, by: "claude:capture", now });
    const r = await runReadRequest(db, request.id, deps({ openFods: fods({ [`https://frontofficedynastysports.com${path}`]: waive }), login: { username: "kyle-fods", password: "pw-zq9" } }));
    expect(r.status).toBe("done");
    expect(r.note).toMatch(/kept \/nba\/waive\?player=.* \(HTTP 200, .*forms: \/nba\/waive\)/);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.kind, FODS_PAGE_KIND));
    const p = snap!.payload as { path: string; html: string };
    expect(p.path).toBe(path);
    expect(p.html).toContain('action="/nba/waive"');
    expect(p.html).toContain(`name="player" value="${id}"`);
    expect(p.html).not.toContain("sess-abc");
    expect(p.html).not.toContain("kyle-fods");
    await close();
  });

  it("reads only My Team, the G-League page, a player's page and his waive form", async () => {
    expect(fodsCapturePath("/nba/my-team")).toBe("/nba/my-team");
    expect(fodsCapturePath(`/nba/player/${id}`)).toBe(`/nba/player/${id}`);
    for (const bad of ["/admin", `/nba/player/${id}/drop`, "https://example.com/nba/my-team", "/nba/waive?player=x", "", null]) expect(() => fodsCapturePath(bad)).toThrow(/not a FODS page/);
    const { db, close } = await setup();
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-page", target: "/admin/users", by: "claude:capture", now });
    expect((await runReadRequest(db, request.id, deps())).status).toBe("failed");
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, FODS_PAGE_KIND))).toEqual([]);
    await close();
  });

  it("reads the baseball side's read pages too, saved with no league (Kyle's Gwinnett Stripers, Dec 10 2026)", () => {
    const team = "1db017ca-548e-4e3c-a419-863e4981d64d";
    for (const ok of ["/baseball", `/baseball/roster/${team}`, `/baseball/player/${id}`, "/baseball/activity?league_id=22222222-2222-2222-2222-222222222222&transaction_type=", "/baseball/calendar?league_id=22222222-2222-2222-2222-222222222222&year=2027", "/baseball/team-control", "/baseball/free-agents?type=mlb&league_id=22222222-2222-2222-2222-222222222222&q=Alec%20Bohm&sort=points"]) {
      expect(fodsCapturePath(ok)).toBe(ok);
      expect(captureLeague(ok)).toBeUndefined();
    }
    expect(captureLeague("/nba/my-team")).toBe("hawks");
    // A query the read pages do not take, a write path, the NBA side's pages by the baseball door: refused.
    for (const bad of ["/baseball/team-control?accept=1", "/baseball/free-agents?q=<script>", `/baseball/roster/${team}/drop`, "/baseball/extension/submit", "/baseball/trades/new", "/baseball/../nba/my-team", "/baseballx"]) expect(() => fodsCapturePath(bad)).toThrow(/not a FODS page/);
  });

  it("cuts only values whose name says token, never the form's own fields", () => {
    expect(scrubCapturedPage('<input type="hidden" name="authenticity_token" value="x1"><input name="amount" value="5">', undefined)).toBe('<input type="hidden" name="authenticity_token" value="[cut]"><input name="amount" value="5">');
  });

  it("looks at every name and id on a tag, and cuts the stored login (audit S-05)", () => {
    // The token's name after an innocent id, or its id after an innocent name: both cut.
    expect(scrubCapturedPage('<input id="f1" type="hidden" name="csrf_token" value="s3cr3t">', undefined)).toBe('<input id="f1" type="hidden" name="csrf_token" value="[cut]">');
    expect(scrubCapturedPage('<meta name="page" id="csrf-meta" content="s3cr3t">', undefined)).toBe('<meta name="page" id="csrf-meta" content="[cut]">');
    // A data- attribute that ends in "name" is not the tag's name.
    expect(scrubCapturedPage('<input data-name="token" name="amount" value="5">', undefined)).toBe('<input data-name="token" name="amount" value="5">');
    // The login FODS printed on the page after a waive: cut when the executor passes it (it passed none before).
    const html = scrubCapturedPage("<p>Signed in as kyle.owner@example.com</p>", { username: "kyle.owner@example.com", password: "pw-123456" });
    expect(html).not.toContain("kyle.owner@example.com");
  });
});

describe("starting reads", () => {
  it("stores a multi-use start token and starts the requests nobody started", async () => {
    const { db, close } = await setup();
    const minted: Array<[string, Date]> = [];
    expect(await armReadToken(db, { now, mint: async (t, e) => (minted.push([t, e]), "tok") })).toBe(true);
    expect(minted[0]![0]).toBe("hawks-read");
    expect(await validTaskToken(db, "hawks-read", { now })).toBe("tok");
    expect(await armReadToken(db, { now, mint: async () => { throw new Error("no run context"); } })).toBe(false);
    const { request } = await requestRead(db, { leagueId: "hawks", kind: "fods-cap", by: "kyle:site", now });
    const started: string[] = [];
    expect(await startStaleReads(db, async (id) => void started.push(id), { now: new Date(now.getTime() + 5 * 60_000) })).toEqual([request.id]);
    await close();
  });

  it("takes the request id from the SDK's object or the site's JSON string, and refuses a payload without one", () => {
    const id = "a961be01-16de-4a68-8300-cd13639df07f";
    expect(readRequestIdOf({ requestId: id })).toBe(id);
    // What Trigger.dev delivered for the site's "Read from FODS now" on Oct 30 2026 (run_06gp0nq2n82g3mtj99ls9vtca2).
    expect(readRequestIdOf(JSON.stringify({ requestId: id }))).toBe(id);
    expect(() => readRequestIdOf("not json")).toThrow(/not JSON/);
    expect(() => readRequestIdOf(JSON.stringify({}))).toThrow(/no requestId/);
    expect(() => readRequestIdOf(undefined)).toThrow(/no requestId/);
    expect(() => readRequestIdOf({ requestId: "" })).toThrow(/no requestId/);
  });

  it("slims a page for the archive", () => {
    expect(slimHtml("<p>a</p>\n\n  <script>x()</script><style>.a{}</style>")).toBe("<p>a</p> <script></script><style></style>");
  });
});
