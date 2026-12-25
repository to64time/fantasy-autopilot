/**
 * What the FODS jobs share about signing in (audits R-05, S-06, O-04): a refused stored login is remembered across
 * browsers and runs and not typed again until it is cleared; the executors say so once; the signed-in session is kept
 * sealed. On PGlite, with a stand-in for the Browserless browser. The login here is made up.
 */
import { describe, expect, it } from "vitest";
import { type FodsRemoteBrowser, FodsSignInRefusedError, LoginRequiredError, MY_TEAM_URL } from "@fa/connector-fods";
import { browserSessions, exceptions, leagues, resolveException } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { eq } from "drizzle-orm";
import { FODS_LOGIN_REQUIRED, FodsSignInHeldError, fodsLoginTag, fodsSessionState, fodsSignInHold, noteFodsSignIn } from "../src/lib/fods-session";
import { openFods } from "../src/lib/hawks-reads";

const KEY = "k".repeat(40);
const ENV = { FODS_USERNAME: "owner@example.test", FODS_PASSWORD: "made-up-pass-1", APPROVAL_SECRET: "s".repeat(40), BROWSERLESS_TOKEN: "t" };
const SIGN_IN = '<html><body><form action="/login"><input name="username"><input type="password" name="password"></form></body></html>';

async function setup() {
  const h = await openMemoryDb();
  await h.db.insert(leagues).values({ id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax", settings: {} as never });
  return h;
}

/** A browser whose every page is FODS's sign-in page; what was typed and which cookies it was given are logged. */
function signInWall() {
  const log = { typed: 0, cookies: [] as Array<{ name: string; value: string }> };
  const connect = async (): Promise<FodsRemoteBrowser> => {
    let current = "";
    return {
      newContext: async () => ({
        addCookies: async (c) => void log.cookies.push(...c.map((x) => ({ name: x.name, value: x.value }))),
        cookies: async () => [],
        newPage: async () => ({
          goto: async (url) => {
            current = url;
            return { status: () => 200 };
          },
          url: () => (current ? "https://frontofficedynastysports.com/login" : ""),
          content: async () => SIGN_IN,
          fill: async () => void log.typed++,
          click: async () => void log.typed++,
          press: async () => void log.typed++,
          check: async () => void log.typed++,
          waitForURL: async () => undefined,
        }),
      }),
      close: async () => undefined,
    };
  };
  return { connect, log };
}

const MY_TEAM = '<html><body><a href="/logout">Sign out</a><h1>My Team</h1></body></html>';

/**
 * FODS as it was on Dec 22 and Dec 24, 2026: the login is taken in an empty browser, and answered with the sign-in page
 * again in one that still holds a run-out session.
 */
function fodsWithRunOutSession() {
  const log = { sent: 0 };
  const connect = async (): Promise<FodsRemoteBrowser> => ({
    newContext: async () => {
      let jar: Array<{ name: string; value: string }> = [];
      const signedIn = () => jar.some((c) => c.value === "new-session");
      return {
        addCookies: async (c) => void jar.push(...c.map((x) => ({ name: x.name, value: x.value }))),
        cookies: async () => jar,
        newPage: async () => {
          let current = "";
          const open = (url: string) => (current = signedIn() ? url : "https://frontofficedynastysports.com/login");
          const send = async () => {
            log.sent++;
            if (!jar.length) jar = [{ name: "session", value: "new-session" }];
            open(MY_TEAM_URL);
          };
          return {
            goto: async (url) => (open(url), { status: () => 200 }),
            url: () => current,
            content: async () => (signedIn() ? MY_TEAM : SIGN_IN),
            fill: async () => undefined,
            click: send,
            press: send,
            check: async () => undefined,
            waitForURL: async () => undefined,
          };
        },
      };
    },
    close: async () => undefined,
  });
  return { connect, log };
}

describe("a refused FODS sign-in is remembered (audit R-05)", () => {
  it("opens the reads' exception once, tagged with the login that was tried and never with the login itself", async () => {
    const { db, close } = await setup();
    try {
      const refused = new FodsSignInRefusedError("the form came back");
      const first = await noteFodsSignIn(db, refused, { waiting: "The approved G-League bid for A Player", env: ENV });
      expect(first).toMatchObject({ created: true, title: "Hawks: FODS needs a sign-in" });
      expect(first!.body).toMatch(/A Player could not be sent.*stays approved/);
      const again = await noteFodsSignIn(db, refused, { waiting: "The approved G-League bid for A Player", env: ENV });
      expect(again).toMatchObject({ created: false });
      const open = await db.select().from(exceptions).where(eq(exceptions.kind, FODS_LOGIN_REQUIRED));
      expect(open).toHaveLength(1);
      expect(open[0]).toMatchObject({ leagueId: "hawks", status: "open", blocks: false });
      expect(open[0]!.message).toContain(`[stored login ${fodsLoginTag({ username: ENV.FODS_USERNAME, password: ENV.FODS_PASSWORD }, ENV)}]`);
      expect(open[0]!.message).not.toContain(ENV.FODS_USERNAME);
      expect(open[0]!.message).not.toContain(ENV.FODS_PASSWORD);
      // Any other error is not a sign-in stop.
      expect(await noteFodsSignIn(db, new Error("Browserless unavailable"), { waiting: "x", env: ENV })).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("holds the login until Kyle resolves the exception or the stored login changes", async () => {
    const { db, close } = await setup();
    try {
      expect(await fodsSignInHold(db, ENV)).toBeUndefined();
      await noteFodsSignIn(db, new FodsSignInRefusedError("the form came back"), { waiting: "x", env: ENV });
      expect((await fodsSessionState(db, { env: ENV })).held).toBeDefined();
      // A changed password is another login: it may be tried once.
      expect(await fodsSignInHold(db, { ...ENV, FODS_PASSWORD: "made-up-pass-2" })).toBeUndefined();
      const [row] = await db.select().from(exceptions).where(eq(exceptions.kind, FODS_LOGIN_REQUIRED));
      await resolveException(db, row!.id, "signed in again");
      expect((await fodsSessionState(db, { env: ENV })).held).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("a sign-in FODS asked for with no login to type (a stale cookie) holds nothing: the login was not what failed", async () => {
    const { db, close } = await setup();
    try {
      await noteFodsSignIn(db, new LoginRequiredError("https://frontofficedynastysports.com/login"), { waiting: "x", env: ENV });
      expect(await fodsSignInHold(db, ENV)).toBeUndefined();
    } finally {
      await close();
    }
  });

  it("while it is held, no browser types the login: with a cookie the read stops at the sign-in page, without one nothing opens", async () => {
    const held = { held: { since: new Date("2026-12-17T17:00:00Z") } };
    expect(() => openFods({ connect: signInWall().connect, env: ENV, state: held })).toThrow(FodsSignInHeldError);
    try {
      openFods({ connect: signInWall().connect, env: ENV, state: held });
    } catch (e) {
      // Kyle's times are Pacific, and the note never carries the login.
      expect((e as Error).message).toMatch(/Dec 17, 9:00 AM PT/);
      expect((e as Error).message).not.toContain(ENV.FODS_PASSWORD);
    }
    const wall = signInWall();
    const b = openFods({ connect: wall.connect, env: { ...ENV, FODS_COOKIE: "session=old" }, state: held });
    await expect(b.get(MY_TEAM_URL)).rejects.toBeInstanceOf(LoginRequiredError);
    expect(wall.log.typed).toBe(0);
  });
});

describe("the signed-in session is kept sealed (audit O-04)", () => {
  it("is stored only as sealed text, opened for the next run, and dropped when FODS no longer takes it", async () => {
    const { db, close } = await setup();
    try {
      const env = { ...ENV, YAHOO_SESSION_KEY: KEY };
      const state = await fodsSessionState(db, { env });
      expect(state.cookies).toBeUndefined();
      await state.save!([{ name: "session", value: "kept-secret-value" }]);
      const [row] = await db.select().from(browserSessions).where(eq(browserSessions.platform, "fods"));
      expect(row!.sealed).not.toContain("kept-secret-value");
      const next = await fodsSessionState(db, { env });
      expect(next.cookies).toEqual([{ name: "session", value: "kept-secret-value" }]);
      // The next run's browser starts from the kept jar. FODS shows its sign-in page anyway: the jar is stale.
      const wall = signInWall();
      const b = openFods({ connect: wall.connect, env: { ...env, FODS_USERNAME: undefined, FODS_PASSWORD: undefined }, state: next });
      await expect(b.get(MY_TEAM_URL)).rejects.toBeInstanceOf(LoginRequiredError);
      expect(wall.log.cookies).toEqual([{ name: "session", value: "kept-secret-value" }]);
      await b.close();
      expect(await db.select().from(browserSessions).where(eq(browserSessions.platform, "fods"))).toEqual([]);
    } finally {
      await close();
    }
  });

  it("when the kept session has run out the run signs in again and keeps the new one in its place (Dec 24 2026)", async () => {
    const { db, close } = await setup();
    try {
      const env = { ...ENV, YAHOO_SESSION_KEY: KEY };
      await (await fodsSessionState(db, { env })).save!([{ name: "session", value: "run-out" }]);
      const fods = fodsWithRunOutSession();
      const b = openFods({ connect: fods.connect, env, state: await fodsSessionState(db, { env }) });
      expect((await b.get(MY_TEAM_URL)).html).toBe(MY_TEAM);
      await b.close();
      expect(fods.log.sent).toBe(1);
      const next = await fodsSessionState(db, { env });
      expect(next.held).toBeUndefined();
      expect(next.cookies).toEqual([{ name: "session", value: "new-session" }]);
      // The run after it starts from the new session and types nothing.
      const after = openFods({ connect: fods.connect, env, state: next });
      expect((await after.get(MY_TEAM_URL)).html).toBe(MY_TEAM);
      await after.close();
      expect(fods.log.sent).toBe(1);
    } finally {
      await close();
    }
  });

  it("without the sealing key nothing is kept, and a jar that does not open under the key is dropped", async () => {
    const { db, close } = await setup();
    try {
      expect((await fodsSessionState(db, { env: ENV })).save).toBeUndefined();
      const env = { ...ENV, YAHOO_SESSION_KEY: KEY };
      await (await fodsSessionState(db, { env })).save!([{ name: "session", value: "v" }]);
      const other = await fodsSessionState(db, { env: { ...ENV, YAHOO_SESSION_KEY: "z".repeat(40) } });
      expect(other.cookies).toBeUndefined();
      expect(await db.select().from(browserSessions)).toEqual([]);
    } finally {
      await close();
    }
  });
});
