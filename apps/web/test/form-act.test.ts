/**
 * The site's buttons as plain form posts to a fixed URL (Kyle, Nov 5 2026: "Buttons that survive a deploy"): the route's
 * rules on made-up actions (Next's own `redirect` followed as a 303, a return goes back, an error goes back with a
 * flash, an unknown name asks for a reload, another site's post refused), every actions file's exports registered,
 * and no form left posting to a server action except the sign-in.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { notFound, redirect } from "next/navigation";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type FormAction, actUrl, runFormAction, sameSite } from "../lib/act";
import { FORM_ACTIONS } from "../lib/act-registry";
import { sessionValue } from "../lib/session";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const SECRET = "test-site-secret";
const signedIn = `fa_session=${await sessionValue(SECRET)}`;
const site = new Headers({ origin: "https://fa.example.com", cookie: `other=1; ${signedIn}` });
const hosts = ["fa.example.com"];
const actions: Record<string, FormAction> = {
  goes: async () => redirect("/l/hawks/brainstorm?flash=Liked&tone=good"),
  returns: async () => undefined,
  breaks: async () => {
    throw new Error("the database is asleep at postgres://user:pw@host");
  },
  missing: async () => notFound(),
};

beforeAll(() => vi.stubEnv("SITE_SECRET", SECRET));
afterAll(() => vi.unstubAllEnvs());

describe("a button posted to /api/act/<name>", () => {
  it("follows the action's own redirect as a 303", async () => {
    expect(await runFormAction("goes", form({ back: "/" }), site, hosts, actions)).toEqual({ status: 303, outcome: "ran", location: "/l/hawks/brainstorm?flash=Liked&tone=good" });
  });
  it("goes back to the form's page when the action returns, and with a flash when it fails", async () => {
    expect(await runFormAction("returns", form({ back: "/l/hypeseason/settings" }), site, hosts, actions)).toEqual({ status: 303, outcome: "ran", location: "/l/hypeseason/settings" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broke = await runFormAction("breaks", form({ back: "/exceptions" }), site, hosts, actions);
    expect(broke.status).toBe(303);
    expect(broke.location).toMatch(/^\/exceptions\?flash=Not\+saved%3A\+an\+error\+on\+the\+site/);
    expect(broke.location).toMatch(/tone=bad/);
    // The error's own text stays in the site's log, never in the URL (audit BUG-201).
    expect(broke.location).not.toMatch(/asleep|postgres/);
    expect(String(logged.mock.calls[0]?.[0])).toMatch(/breaks.*the database is asleep/);
    logged.mockRestore();
  });
  it("says a league or move that no longer exists in plain words, not Next's error code (audit BUG-201)", async () => {
    const r = await runFormAction("missing", form({ back: "/l/gone/settings" }), site, hosts, actions);
    expect(r.status).toBe(303);
    expect(r.location).toMatch(/^\/l\/gone\/settings\?flash=Not\+saved%3A\+that\+league\+or\+move\+no\+longer\+exists/);
    expect(decodeURIComponent(r.location!)).not.toMatch(/NEXT_|404/);
  });
  it("runs nothing without a valid session cookie: the sign-in page, back to the form's page (audit BUG-203)", async () => {
    let ran = 0;
    const counted: Record<string, FormAction> = { counts: async () => void ran++ };
    for (const cookie of [undefined, "fa_session=forged", "other=1"]) {
      const h = new Headers({ origin: "https://fa.example.com", ...(cookie ? { cookie } : {}) });
      expect(await runFormAction("counts", form({ back: "/l/hawks/league?team=MIA" }), h, hosts, counted)).toEqual({ status: 303, outcome: "signin", location: "/login?next=%2Fl%2Fhawks%2Fleague&tap=1" });
    }
    vi.stubEnv("SITE_SECRET", "");
    expect((await runFormAction("counts", form({ back: "/" }), site, hosts, counted)).location).toBe("/login?next=%2F&tap=1");
    vi.stubEnv("SITE_SECRET", SECRET);
    expect(ran).toBe(0);
    expect(await runFormAction("counts", form({ back: "/" }), site, hosts, counted)).toEqual({ status: 303, outcome: "ran", location: "/" });
    expect(ran).toBe(1);
  });
  it("asks for a reload on a name it does not know, and never runs an object's own keys", async () => {
    for (const name of ["noSuchAction", "constructor", "__proto__", "toString"]) {
      const r = await runFormAction(name, form({ back: "/" }), site, hosts, actions);
      expect(r.status).toBe(303);
      expect(r.location).toMatch(/older\+version/);
    }
  });
  it("sends Kyle back only to a path on this site", async () => {
    const r = await runFormAction("returns", form({ back: "https://evil.example/x" }), site, hosts, actions);
    expect(r.location).toBe("/");
  });
  it("refuses another site's post by its Origin, else its Referer; with neither, the Lax cookie and the sign-in decide", async () => {
    expect((await runFormAction("returns", form({}), new Headers({ origin: "https://evil.example" }), hosts, actions)).status).toBe(403);
    expect(sameSite(new Headers({ referer: "https://evil.example/page" }), hosts)).toBe(false);
    expect(sameSite(new Headers({ referer: "https://fa.example.com/l/hawks" }), hosts)).toBe(true);
    expect(sameSite(new Headers({ origin: "not a url" }), hosts)).toBe(false);
    expect(sameSite(new Headers(), hosts)).toBe(true);
  });
  it("refuses a post whose Origin is null, whatever its Referer says (audit S-06)", async () => {
    expect(sameSite(new Headers({ origin: "null" }), hosts)).toBe(false);
    expect(sameSite(new Headers({ origin: "null", referer: "https://fa.example.com/l/hawks" }), hosts)).toBe(false);
    const r = await runFormAction("returns", form({}), new Headers({ origin: "null", cookie: site.get("cookie")! }), hosts, actions);
    expect(r.status).toBe(403);
    expect(r.outcome).toBe("refused");
    expect(sameSite(new Headers({ origin: "https://fa.example.com" }), hosts)).toBe(true);
  });
  it("names a fixed URL", () => {
    expect(actUrl("decideMove")).toBe("/api/act/decideMove");
  });
});

describe("every button goes through the fixed URL", () => {
  const root = join(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(join(root, dir)).flatMap((f) => {
      const p = join(dir, f);
      return statSync(join(root, p)).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
    });
  it("registers every exported action of every actions file", () => {
    const actionFiles = files("app").filter((f) => /actions\.ts$/.test(f));
    expect(actionFiles.length).toBeGreaterThanOrEqual(6);
    for (const f of actionFiles) {
      const exported = [...readFileSync(join(root, f), "utf8").matchAll(/^export async function (\w+)/gm)].map((m) => m[1]!);
      for (const name of exported) expect(Object.keys(FORM_ACTIONS), `${f}: ${name}`).toContain(name);
    }
  });
  it("leaves no form posting to a server action but the sign-in, and every fixed URL names a registered action", () => {
    for (const f of [...files("app"), ...files("components")]) {
      const s = readFileSync(join(root, f), "utf8");
      for (const m of s.matchAll(/<form\b[^>]*\baction=\{(\w+)\}/g)) {
        const isGet = /method="get"/.test(m[0]);
        if (!isGet) expect(`${f}: ${m[1]}`).toBe("app/login/page.tsx: signIn");
      }
      for (const m of s.matchAll(/actUrl\("(\w+)"\)/g)) expect(Object.keys(FORM_ACTIONS), `${f}`).toContain(m[1]);
    }
  });
});
