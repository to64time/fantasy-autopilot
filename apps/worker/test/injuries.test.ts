/** Late injury news for the Hawks (Kyle, Oct 24 2026: ESPN live + Fantrax tags, newest wins). */
import { describe, expect, it } from "vitest";
import type { NbaLiveInjury } from "@fa/ingest";
import { availabilityFactor } from "@fa/planner";
import { leagues } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { archiveFantraxRoster, fantraxTagSince, loadEspnLiveInjuries, newestInjury, tagSinceFromReads, tagsInArchivedRead } from "../src/lib/hawks";
import { type JsonBrowser, readJsonInBrowser } from "../src/lib/browserless";

const espn = (fantasyStatus: NbaLiveInjury["fantasyStatus"], updatedAt?: string): NbaLiveInjury => ({ asOf: "2026-10-24", athleteId: "1", name: "P", position: "G", status: "x", fantasyStatus, injury: "Knee", updatedAt: updatedAt ? new Date(updatedAt) : undefined });
const out = { status: "OUT" as const, label: "Hamstring - Out - Expected return Oct 30" };
const gtd = { status: "GTD" as const, label: "Hamstring - Game-time decision" };
const t = (iso: string) => new Date(iso);

describe("newestInjury", () => {
  it("one report beats silence; agreeing reports keep ESPN's row", () => {
    expect(newestInjury(undefined, undefined, undefined)).toEqual({});
    expect(newestInjury(espn("GTD"), undefined, undefined)).toMatchObject({ source: "ESPN", injury: { fantasyStatus: "GTD" } });
    expect(newestInjury(undefined, out, t("2026-10-24T20:00:00Z"))).toMatchObject({ source: "Fantrax", injury: { fantasyStatus: "OUT", injury: "Hamstring" } });
    expect(newestInjury(espn("OFS"), out, undefined)).toMatchObject({ source: "ESPN", injury: { fantasyStatus: "OFS" } });
  });
  it("disagreeing reports: the newer one; a side with a time beats one without; neither: OUT", () => {
    expect(newestInjury(espn("GTD", "2026-10-24T21:00:00Z"), out, t("2026-10-24T22:00:00Z"))).toMatchObject({ source: "Fantrax", overrode: true, injury: { fantasyStatus: "OUT" } });
    expect(newestInjury(espn("OUT", "2026-10-24T22:30:00Z"), gtd, t("2026-10-24T22:00:00Z"))).toMatchObject({ source: "ESPN", overrode: true, injury: { fantasyStatus: "OUT" } });
    // The daily file has no time; the tag's first sighting is one.
    expect(newestInjury(espn("OUT"), gtd, t("2026-10-24T22:00:00Z"))).toMatchObject({ source: "Fantrax", injury: { fantasyStatus: "GTD" } });
    expect(newestInjury(espn("GTD", "2026-10-24T22:00:00Z"), out, undefined)).toMatchObject({ source: "ESPN" });
    expect(newestInjury(espn("GTD"), out, undefined)).toMatchObject({ source: "Fantrax", injury: { fantasyStatus: "OUT" } });
    expect(newestInjury(espn("OUT"), gtd, undefined)).toMatchObject({ source: "ESPN", injury: { fantasyStatus: "OUT" } });
  });
  it("a tag shown since the oldest read on record may be older than it: newer only against an ESPN entry after it, else the stricter wins (audit D-13)", () => {
    const from = t("2026-12-20T17:00:00Z");
    // ESPN has him Out since Friday; Fantrax's day-to-day tag has shown on every read of the two days: ESPN's Out stands.
    const old = newestInjury(espn("OUT", "2026-12-18T20:00:00Z"), gtd, from, { tagsFrom: from });
    expect(old).toMatchObject({ source: "ESPN", by: "stricter", injury: { fantasyStatus: "OUT" } });
    // The other way round: Fantrax's Out (shown all along) beats ESPN's older day-to-day.
    expect(newestInjury(espn("GTD", "2026-12-18T20:00:00Z"), out, from, { tagsFrom: from })).toMatchObject({ source: "Fantrax", by: "stricter", injury: { fantasyStatus: "OUT" } });
    // ESPN's entry came after the tag was already showing: ESPN is newer, whatever the tag's real start.
    expect(newestInjury(espn("GTD", "2026-12-21T20:00:00Z"), out, from, { tagsFrom: from })).toMatchObject({ source: "ESPN", by: "newer" });
    // A tag first seen after the oldest read has a known start: the newer side wins as before (he was upgraded).
    expect(newestInjury(espn("OUT", "2026-12-18T20:00:00Z"), gtd, t("2026-12-21T17:00:00Z"), { tagsFrom: from })).toMatchObject({ source: "Fantrax", by: "newer", injury: { fantasyStatus: "GTD" } });
    // Without the window (another team's values) nothing changes: the tag's date is taken as its start.
    expect(newestInjury(espn("OUT", "2026-12-18T20:00:00Z"), gtd, from)).toMatchObject({ source: "Fantrax", injury: { fantasyStatus: "GTD" } });
  });
  it("Fantrax's label rides as the comment, so its cue word sets the rate (audit D-13: a Fantrax Doubtful counted 0.5)", () => {
    const doubtful = newestInjury(undefined, { status: "GTD", label: "Knee - Doubtful" }, t("2026-12-21T17:00:00Z"));
    expect(doubtful.injury).toMatchObject({ fantasyStatus: "GTD", injury: "Knee", comment: "Knee - Doubtful" });
    expect(availabilityFactor(doubtful.injury!.fantasyStatus, doubtful.injury!.comment)).toBe(0.03);
    const plain = newestInjury(undefined, gtd, undefined);
    expect(availabilityFactor(plain.injury!.fantasyStatus, plain.injury!.comment)).toBe(0.5);
  });
});

describe("since when Fantrax shows a tag", () => {
  const read = (at: string, tags: Record<string, "OUT" | "GTD" | undefined>) => ({ at: t(at), tags: new Map(Object.entries(tags)) });
  it("the earliest read of the unbroken run with the same tag; a new or changed tag dates from its first read", () => {
    const since = tagSinceFromReads([
      read("2026-10-24T22:00:00Z", { a: "OUT", b: "GTD", c: "OUT", d: undefined }),
      read("2026-10-24T16:00:00Z", { a: "OUT", b: "OUT", d: "GTD" }),
      read("2026-10-23T22:00:00Z", { a: "OUT", b: "OUT" }),
      read("2026-10-23T16:00:00Z", { b: "OUT" }),
    ]);
    expect(since.get("a")).toEqual(t("2026-10-23T22:00:00Z"));
    expect(since.get("b")).toEqual(t("2026-10-24T22:00:00Z"));
    expect(since.get("c")).toEqual(t("2026-10-24T22:00:00Z"));
    expect(since.has("d")).toBe(false);
    expect(tagSinceFromReads([]).size).toBe(0);
  });
  it("reads the tags from an archived fantrax-roster payload", () => {
    const payload = { read: "plan", teamId: "x", response: { tables: [{ rows: [{ scorer: { scorerId: "a", icons: [{ typeId: "30", tooltip: "Back - Out Indefinitely" }] } }, { scorer: { scorerId: "b", icons: [{ typeId: "9", tooltip: "Oct 22, 1:00 PM: news" }] } }, { cells: [] }] }] } };
    expect([...tagsInArchivedRead(payload)]).toEqual([["a", "OUT"], ["b", undefined]]);
  });
  it("from the archive: each tag's first sighting and the oldest read of the two days (audit D-13)", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" });
      const data = (icons: unknown[]) => ({ tables: [{ rows: [{ scorer: { scorerId: "a", icons } }] }] });
      const now = t("2026-12-22T17:00:00Z");
      await archiveFantraxRoster(db, { data: data([{ typeId: "1", tooltip: "Knee - Day-to-Day" }]), date: "2026-12-19", now: t("2026-12-19T17:00:00Z"), teamId: "me", read: "plan" }); // older than two days: not read
      await archiveFantraxRoster(db, { data: data([{ typeId: "1", tooltip: "Knee - Day-to-Day" }]), date: "2026-12-21", now: t("2026-12-21T17:00:00Z"), teamId: "me", read: "plan" });
      await archiveFantraxRoster(db, { data: data([]), date: "2026-12-21", now: t("2026-12-21T16:00:00Z"), teamId: "other", read: "opponent" });
      await archiveFantraxRoster(db, { data: data([{ typeId: "1", tooltip: "Knee - Day-to-Day" }]), date: "2026-12-22", now, teamId: "me", read: "plan" });
      const tags = await fantraxTagSince(db, "me", now);
      expect(tags.since.get("a")).toEqual(t("2026-12-21T17:00:00Z"));
      expect(tags.from).toEqual(t("2026-12-21T17:00:00Z"));
    } finally {
      await close();
    }
  });
});

describe("loadEspnLiveInjuries", () => {
  type Answer = { status: number; body: string; server?: string };
  type Fetched = Answer | Error | Array<Answer | Error>;
  // `pages`: what each address answers on a goto; `fetched`: what a fetch of each address from inside the page answers
  // (a list: one answer per try); `scraped`: what the page's own tables read as.
  const browser = (pages: Record<string, Answer | Error>, fetched: Record<string, Fetched> = {}, scraped?: unknown) => {
    const urls: string[] = [];
    const agents: Array<string | undefined> = [];
    let closed = false;
    const tries = new Map<string, number>();
    const b: JsonBrowser = {
      newContext: async (options) => {
        agents.push(options.userAgent);
        return {
          newPage: async () => ({
            goto: async (url: string) => {
              urls.push(url);
              const a = pages[url];
              if (!a) throw new Error(`unexpected ${url}`);
              if (a instanceof Error) throw a;
              return { status: () => a.status, text: async () => a.body, headers: (): Record<string, string> => (a.server ? { server: a.server } : {}) };
            },
            waitForLoadState: async () => void urls.push("load"),
            evaluate: async <R, A>(fn: string | ((arg: A) => R | Promise<R>), arg?: A) => {
              if (typeof fn === "string") {
                urls.push("read the page");
                if (scraped instanceof Error) throw scraped;
                return scraped as R;
              }
              const u = (arg as unknown as readonly [string, number])[0];
              urls.push(`fetch ${u}`);
              const all = fetched[u];
              if (!all) throw new Error("no fetch expected");
              const n = tries.get(u) ?? 0;
              tries.set(u, n + 1);
              const f = Array.isArray(all) ? all[Math.min(n, all.length - 1)]! : all;
              if (f instanceof Error) throw f;
              return { status: f.status, server: f.server, body: f.body } as R;
            },
          }),
        };
      },
      close: async () => void (closed = true),
    };
    return { connect: async () => b, urls, agents, closed: () => closed };
  };
  const API = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries";
  const MIRROR = "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/injuries";
  const PAGE = "https://www.espn.com/nba/injuries";
  const doc = { injuries: [{ id: "1", injuries: [{ date: "2026-10-24T21:12Z", status: "Out", athlete: { id: "9", displayName: "P" }, details: { fantasyStatus: { abbreviation: "OUT" } } }] }] };
  const ok: Answer = { status: 200, body: JSON.stringify(doc) };
  const denied: Answer = { status: 403, server: "AkamaiGHost", body: "<HTML><HEAD>\n<TITLE>Access Denied</TITLE>\n</HEAD><BODY>Reference #18.1</BODY></HTML>" };
  const refused = (url: string) => `HTTP 403 from ${url} (server AkamaiGHost): Access Denied Reference #18.1`;
  const page: Answer = { status: 200, body: "<html></html>" };
  const destroyed = new Error("page.evaluate: Execution context was destroyed, most likely because of a navigation");
  const tables = { url: PAGE, title: "NBA Injuries", tables: [{ team: "Atlanta Hawks", head: ["NAME", "POS", "EST. RETURN DATE", "STATUS", "COMMENT"], rows: [[{ text: "P", href: "https://www.espn.com/nba/player/_/id/9/p" }, { text: "G" }, { text: "Oct 30" }, { text: "Out" }, { text: "Oct 24: P (knee) is out." }]] }] };
  const now = t("2026-10-24T22:00:00Z");
  it("reads ESPN's list in the browser, as a real Chrome, and keeps a trimmed record with the route", async () => {
    const b = browser({ [API]: ok });
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: "Mozilla/5.0 Chrome/155" });
    expect(b.urls).toEqual([API]);
    expect(b.agents).toEqual(["Mozilla/5.0 Chrome/155"]);
    expect(b.closed()).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")?.fantasyStatus).toBe("OUT");
    expect(r.record).toMatchObject({ players: 1, fetchedAt: now.toISOString(), route: API, how: "address" });
    expect(r.record).not.toHaveProperty("refused");
  });
  it("the address refused (Akamai, from Dec 2 2026): the site.web.api mirror in the same browser, the refusal on record", async () => {
    const b = browser({ [API]: denied, [MIRROR]: ok });
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(b.urls).toEqual([API, MIRROR]);
    expect(r.live?.byAthlete.get("9")?.fantasyStatus).toBe("OUT");
    expect(r.record).toMatchObject({ route: MIRROR, how: "address", refused: [refused(API)] });
  });
  it("both addresses refused: fetched from ESPN's own page once it settled; a fetch its reload cut off is tried once more", async () => {
    const b = browser({ [API]: denied, [MIRROR]: denied, [PAGE]: page }, { [API]: denied, [MIRROR]: [destroyed, ok] });
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(b.urls).toEqual([API, MIRROR, PAGE, "load", `fetch ${API}`, `fetch ${MIRROR}`, "load", `fetch ${MIRROR}`]);
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")?.fantasyStatus).toBe("OUT");
    expect(r.record).toMatchObject({ route: MIRROR, how: "page-fetch", refused: [refused(API), refused(MIRROR), `${API} from ${PAGE}: ${refused(API)}`] });
  });
  it("no address answers anywhere: the page's own tables, without a time of update", async () => {
    const b = browser({ [API]: denied, [MIRROR]: denied, [PAGE]: page }, { [API]: denied, [MIRROR]: new Error("TypeError: Failed to fetch") }, tables);
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(b.urls).toEqual([API, MIRROR, PAGE, "load", `fetch ${API}`, `fetch ${MIRROR}`, "read the page"]);
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")).toMatchObject({ fantasyStatus: "OUT", injury: "Knee", returnDate: "2026-10-30" });
    expect(r.live?.byAthlete.get("9")?.updatedAt).toBeUndefined();
    expect(r.record).toMatchObject({ players: 1, route: PAGE, how: "page" });
    expect((r.record.refused as string[])[3]).toBe(`${MIRROR} from ${PAGE}: TypeError: Failed to fetch`);
  });
  it("every route refused: each one's reason on record, and what the page showed when nothing on it parsed", async () => {
    const b = browser({ [API]: denied, [MIRROR]: denied, [PAGE]: page }, { [API]: denied, [MIRROR]: denied }, new Error("boom"));
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(r.live).toBeUndefined();
    expect(r.error).toBe([refused(API), refused(MIRROR), `${API} from ${PAGE}: ${refused(API)}`, `${MIRROR} from ${PAGE}: ${refused(MIRROR)}`, `reading ${PAGE}: boom`].join("; "));
    expect(r.record).toMatchObject({ error: r.error });
    const empty = await loadEspnLiveInjuries({ connect: browser({ [API]: denied, [MIRROR]: denied, [PAGE]: page }, { [API]: denied, [MIRROR]: denied }, { url: "https://www.espn.com/challenge", tables: [], text: "Access Denied" }).connect, now, userAgent: undefined });
    expect(empty.error).toBe("ESPN's injuries page had no player we could read");
    expect(empty.record).toMatchObject({ error: "unrecognized answer", how: "page", raw: expect.stringContaining("challenge") });
    const nothing = await loadEspnLiveInjuries({ connect: browser({ [API]: denied, [MIRROR]: denied, [PAGE]: page }, { [API]: denied, [MIRROR]: denied }, undefined).connect, now, userAgent: undefined });
    expect(nothing.error).toMatch(/reading https:\/\/www\.espn\.com\/nba\/injuries: nothing on the page$/);
    const pageDenied = await loadEspnLiveInjuries({ connect: browser({ [API]: denied, [MIRROR]: denied, [PAGE]: denied }).connect, now, userAgent: undefined });
    expect(pageDenied.error).toBe(`${refused(API)}; ${refused(MIRROR)}; ${PAGE}: ${refused(PAGE)}`);
  });
  it("an address that answers with a page instead of JSON: the next route", async () => {
    const b = browser({ [API]: { status: 200, body: "<html><body>Sign in</body></html>" }, [MIRROR]: ok });
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(r.record).toMatchObject({ route: MIRROR, refused: [`not JSON from ${API}: Sign in`] });
  });
  it("a failed browser or an unrecognized answer: no live list, the reason on record, never a throw", async () => {
    const down = await loadEspnLiveInjuries({ connect: async () => { throw new Error("browserless down"); }, now });
    expect(down.error).toMatch(/browserless down/);
    const timeout = await loadEspnLiveInjuries({ connect: browser({ [API]: new Error("Timeout 15000ms exceeded"), [MIRROR]: new Error("Timeout 15000ms exceeded") }).connect, now });
    expect(timeout.error).toMatch(/^Timeout 15000ms exceeded; Timeout.*; https:\/\/www\.espn\.com\/nba\/injuries: unexpected/);
    const odd = await loadEspnLiveInjuries({ connect: browser({ [API]: { status: 200, body: JSON.stringify({ items: [] }) } }).connect, now });
    expect(odd.error).toMatch(/expected shape/);
    expect(odd.record).toMatchObject({ error: "unrecognized answer", raw: '{"items":[]}', route: API });
  });
  it("odd entries in ESPN's answer (a numeric return date, a null entry) never throw out of the run (audit BUG-168)", async () => {
    const answer = { injuries: [null, { id: "1", injuries: [null, { date: "2026-10-24T21:12Z", status: "Out", athlete: { id: "9", displayName: "P" }, details: { fantasyStatus: { abbreviation: "OUT" }, returnDate: 20261201 } }] }] };
    const r = await loadEspnLiveInjuries({ connect: browser({ [API]: { status: 200, body: JSON.stringify(answer) } }).connect, now, userAgent: undefined });
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")).toMatchObject({ fantasyStatus: "OUT", returnDate: undefined });
    expect(r.record).toMatchObject({ players: 1 });
  });
});

describe("readJsonInBrowser's time budget", () => {
  it("routes after the budget are not tried, and say so", async () => {
    let clock = 0;
    const urls: string[] = [];
    const b: JsonBrowser = {
      newContext: async () => ({
        newPage: async () => ({
          goto: async (url: string) => {
            urls.push(url);
            clock += 30_000;
            return { status: () => 403, text: async () => "", headers: () => ({}) };
          },
          evaluate: async () => {
            throw new Error("not reached");
          },
        }),
      }),
      close: async () => undefined,
    };
    await expect(readJsonInBrowser(["a", "b", "c"], { connect: async () => b, now: () => clock, budgetMs: 40_000, via: "p" })).rejects.toThrow(
      "HTTP 403 from a; HTTP 403 from b; c: not tried, the session's time budget ran out; p: not tried, the session's time budget ran out",
    );
    expect(urls).toEqual(["a", "b"]);
  });
});
