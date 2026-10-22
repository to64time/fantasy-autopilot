/**
 * `pnpm fantrax:cookie` without a browser, Fantrax or Trigger.dev: the cookie header from profile cookies, the
 * signed-in proof on Kyle's real roster capture of Oct 21 2026, the update-or-create push, the exception cleanup and
 * the credential checks.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type FantraxTransport, RecordedTransport } from "@fa/connector-fantrax";
import { leagues, openExceptions, raiseException } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";
import { type EnvVarsApi, cookieHeader, pushFantraxCookie, resolveFantraxSignIn, triggerCredentials, verifyFantraxCookie } from "../src/fantrax-session";

const root = new URL("../../../", import.meta.url).pathname;
const rosterData = JSON.parse(readFileSync(root + "fixtures/hawks/fantrax/team-roster-2026-10-21.json", "utf8")).responses[0].data;

describe("pnpm fantrax:cookie", () => {
  it("builds the Cookie header from the profile's cookies, leaving out expired and empty ones", () => {
    const now = Date.parse("2026-10-22T20:00:00Z");
    const header = cookieHeader(
      [
        { name: "JSESSIONID", value: "abc", expires: -1 },
        { name: "uig", value: "u1", expires: now / 1000 + 3600 },
        { name: "old", value: "gone", expires: now / 1000 - 1 },
        { name: "blank", value: "", expires: -1 },
      ],
      now,
    );
    expect(header).toBe("JSESSIONID=abc; uig=u1");
  });

  it("calls a cookie signed in only when Fantrax answers with the Hawks among myTeamIds", async () => {
    const signedIn = await verifyFantraxCookie("JSESSIONID=abc", { transport: new RecordedTransport({ getTeamRosterInfo: rosterData }) });
    expect(signedIn).toEqual({ ok: true, players: expect.any(Number) });
    expect((signedIn as { players: number }).players).toBeGreaterThan(10);

    const anonymous = await verifyFantraxCookie("JSESSIONID=abc", { transport: new RecordedTransport({ getTeamRosterInfo: { ...rosterData, myTeamIds: [] } }) });
    expect(anonymous).toMatchObject({ ok: false, reason: expect.stringMatching(/not signed in/) });

    const bounced: FantraxTransport = { post: async () => ({ status: 302, text: "", finalUrl: "https://www.fantrax.com/login" }) };
    expect(await verifyFantraxCookie("JSESSIONID=stale", { transport: bounced })).toMatchObject({ ok: false, reason: expect.stringMatching(/asked for a login/) });
    expect(await verifyFantraxCookie("")).toEqual({ ok: false, reason: "no Fantrax cookies in the profile yet" });
  });

  it("updates FANTRAX_COOKIE on Production, creates it on a 404, and passes any other error on", async () => {
    const calls: string[] = [];
    const api = (update: () => Promise<unknown>): EnvVarsApi => ({
      update: async (ref, slug, name) => {
        calls.push(`update ${ref} ${slug} ${name}`);
        return update();
      },
      create: async (ref, slug, p) => {
        calls.push(`create ${ref} ${slug} ${p.name}`);
        return {};
      },
    });
    expect(await pushFantraxCookie(api(async () => ({})), "proj_x", "a=1")).toBe("updated");
    expect(await pushFantraxCookie(api(async () => Promise.reject(Object.assign(new Error("not found"), { status: 404 }))), "proj_x", "a=1")).toBe("created");
    await expect(pushFantraxCookie(api(async () => Promise.reject(Object.assign(new Error("unauthorized"), { status: 401 }))), "proj_x", "a=1")).rejects.toThrow("unauthorized");
    expect(calls).toEqual(["update proj_x prod FANTRAX_COOKIE", "update proj_x prod FANTRAX_COOKIE", "create proj_x prod FANTRAX_COOKIE", "update proj_x prod FANTRAX_COOKIE"]);
  });

  it("resolves only the Hawks' open login-required exceptions", async () => {
    const { db, close } = await openMemoryDb();
    try {
      await db.insert(leagues).values([
        { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
        { id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo" },
      ]);
      await raiseException(db, { leagueId: "hawks", kind: "login-required", message: "FANTRAX_COOKIE is not set" });
      const write = await raiseException(db, { leagueId: "hawks", kind: "unverified-write", message: "posted, not confirmed" });
      const yahoo = await raiseException(db, { leagueId: "hypeseason", kind: "login-required", message: "Yahoo" });
      expect(await resolveFantraxSignIn(db, "refreshed")).toBe(1);
      expect((await openExceptions(db, "hawks")).map((e) => e.id)).toEqual([write.id]);
      expect((await openExceptions(db, "hypeseason")).map((e) => e.id)).toEqual([yahoo.id]);
    } finally {
      await close();
    }
  });

  it("checks the Trigger.dev credentials before any window opens", () => {
    expect(() => triggerCredentials({})).toThrow(/TRIGGER_SECRET_KEY/);
    expect(() => triggerCredentials({ TRIGGER_SECRET_KEY: "tr_dev_abc", TRIGGER_PROJECT_REF: "proj_x" })).toThrow(/Production/);
    expect(() => triggerCredentials({ TRIGGER_SECRET_KEY: "tr_prod_abc" })).toThrow(/TRIGGER_PROJECT_REF/);
    expect(triggerCredentials({ TRIGGER_SECRET_KEY: "tr_prod_abc", TRIGGER_PROJECT_REF: "proj_x" })).toEqual({ token: "tr_prod_abc", projectRef: "proj_x" });
    expect(triggerCredentials({ TRIGGER_ACCESS_TOKEN: "tr_pat_abc", TRIGGER_PROJECT_REF: "proj_x" }).token).toBe("tr_pat_abc");
  });
});
