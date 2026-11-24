/** Late injury news for the Hawks (Kyle, Oct 24 2026: ESPN live + Fantrax tags, newest wins). */
import { describe, expect, it } from "vitest";
import type { NbaLiveInjury } from "@fa/ingest";
import { loadEspnLiveInjuries, newestInjury, tagSinceFromReads, tagsInArchivedRead } from "../src/lib/hawks";
import type { JsonBrowser } from "../src/lib/browserless";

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
});

describe("loadEspnLiveInjuries", () => {
  type Answer = { status: number; body: string; server?: string };
  // `pages`: what each address answers on a goto; `fetched`: what a fetch from inside the page answers.
  const browser = (pages: Record<string, Answer | Error>, fetched?: Answer | Error) => {
    const urls: string[] = [];
    const agents: Array<string | undefined> = [];
    let closed = false;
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
            evaluate: async <R, A>(_fn: (arg: A) => R | Promise<R>, arg: A) => {
              urls.push(`fetch ${(arg as unknown as readonly [string, number])[0]}`);
              if (!fetched) throw new Error("no fetch expected");
              if (fetched instanceof Error) throw fetched;
              return { status: fetched.status, server: fetched.server, body: fetched.body } as R;
            },
          }),
        };
      },
      close: async () => void (closed = true),
    };
    return { connect: async () => b, urls, agents, closed: () => closed };
  };
  const API = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries";
  const PAGE = "https://www.espn.com/nba/injuries";
  const doc = { injuries: [{ id: "1", injuries: [{ date: "2026-10-24T21:12Z", status: "Out", athlete: { id: "9", displayName: "P" }, details: { fantasyStatus: { abbreviation: "OUT" } } }] }] };
  const denied: Answer = { status: 403, server: "AkamaiGHost", body: "<HTML><HEAD>\n<TITLE>Access Denied</TITLE>\n</HEAD><BODY>Reference #18.1</BODY></HTML>" };
  const now = t("2026-10-24T22:00:00Z");
  it("reads ESPN's list in the browser, as a real Chrome, and keeps a trimmed record", async () => {
    const b = browser({ [API]: { status: 200, body: JSON.stringify(doc) } });
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: "Mozilla/5.0 Chrome/155" });
    expect(b.urls).toEqual([API]);
    expect(b.agents).toEqual(["Mozilla/5.0 Chrome/155"]);
    expect(b.closed()).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")?.fantasyStatus).toBe("OUT");
    expect(r.record).toMatchObject({ players: 1, fetchedAt: now.toISOString() });
  });
  it("the address refused: fetches it from ESPN's own injuries page in the same browser", async () => {
    const b = browser({ [API]: denied, [PAGE]: { status: 200, body: "<html></html>" } }, { status: 200, body: JSON.stringify(doc) });
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(b.urls).toEqual([API, PAGE, `fetch ${API}`]);
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")?.fantasyStatus).toBe("OUT");
  });
  it("both routes refused: who refused and how, on record", async () => {
    const b = browser({ [API]: denied, [PAGE]: { status: 200, body: "<html></html>" } }, denied);
    const r = await loadEspnLiveInjuries({ connect: b.connect, now, userAgent: undefined });
    expect(r.live).toBeUndefined();
    expect(r.error).toBe(`HTTP 403 from ${API} (server AkamaiGHost): Access Denied Reference #18.1; through ${PAGE}: HTTP 403 from ${API} (server AkamaiGHost): Access Denied Reference #18.1`);
    expect(r.record).toMatchObject({ error: r.error });
    const page = await loadEspnLiveInjuries({ connect: browser({ [API]: denied, [PAGE]: { ...denied } }).connect, now, userAgent: undefined });
    expect(page.error).toMatch(/through https:\/\/www\.espn\.com\/nba\/injuries: HTTP 403 from https:\/\/www\.espn\.com\/nba\/injuries \(server AkamaiGHost\)/);
    const cors = await loadEspnLiveInjuries({ connect: browser({ [API]: denied, [PAGE]: { status: 200, body: "" } }, new Error("TypeError: Failed to fetch")).connect, now, userAgent: undefined });
    expect(cors.error).toMatch(/through .*: TypeError: Failed to fetch$/);
  });
  it("a failed browser or an unrecognized answer: no live list, the reason on record, never a throw", async () => {
    const down = await loadEspnLiveInjuries({ connect: async () => { throw new Error("browserless down"); }, now });
    expect(down.error).toMatch(/browserless down/);
    const timeout = await loadEspnLiveInjuries({ connect: browser({ [API]: new Error("Timeout 15000ms exceeded") }).connect, now });
    expect(timeout.error).toMatch(/Timeout/);
    const odd = await loadEspnLiveInjuries({ connect: browser({ [API]: { status: 200, body: JSON.stringify({ items: [] }) } }).connect, now });
    expect(odd.error).toMatch(/expected shape/);
    expect(odd.record).toMatchObject({ error: "unrecognized answer", raw: '{"items":[]}' });
  });
  it("odd entries in ESPN's answer (a numeric return date, a null entry) never throw out of the run (audit BUG-168)", async () => {
    const answer = { injuries: [null, { id: "1", injuries: [null, { date: "2026-10-24T21:12Z", status: "Out", athlete: { id: "9", displayName: "P" }, details: { fantasyStatus: { abbreviation: "OUT" }, returnDate: 20261201 } }] }] };
    const r = await loadEspnLiveInjuries({ connect: browser({ [API]: { status: 200, body: JSON.stringify(answer) } }).connect, now, userAgent: undefined });
    expect(r.error).toBeUndefined();
    expect(r.live?.byAthlete.get("9")).toMatchObject({ fantasyStatus: "OUT", returnDate: undefined });
    expect(r.record).toMatchObject({ players: 1 });
  });
});
