/**
 * `pnpm fantrax:cookie` on Kyle's PC: refresh the Hawks jobs' Fantrax session in one command (`fantrax-session.ts`).
 *
 *   1. Opens a Chromium window on his Fantrax roster with its own profile (.fantrax-profile/, gitignored). The first
 *      time, or when Fantrax has signed the profile out, he signs in there himself; later runs need no typing.
 *   2. Reads the profile's cookies for Fantrax's API and proves them with one server-side roster read (the Hawks among
 *      `myTeamIds`), the same request the cloud jobs make.
 *   3. Writes FANTRAX_COOKIE to Trigger.dev Production (update, or create the first time). No redeploy is needed.
 *   4. With DATABASE_URL in .env, resolves the Hawks' open `login-required` exceptions so the jobs resume.
 *
 * The cookie is never printed: only how many cookies and characters it holds. Environment (.env in the repo root):
 * TRIGGER_SECRET_KEY (the Production secret key, tr_prod_...) or TRIGGER_ACCESS_TOKEN (tr_pat_...), TRIGGER_PROJECT_REF
 * (proj_...), optional DATABASE_URL, FANTRAX_PROFILE_DIR (default .fantrax-profile), CHROME_PATH.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { configure, envvars } from "@trigger.dev/sdk";
import { openPostgres } from "@fa/db";
import { FANTRAX_API_URL, FANTRAX_ROSTER_PAGE, type CookieCheck, cookieHeader, pushFantraxCookie, resolveFantraxSignIn, triggerCredentials, verifyFantraxCookie } from "./fantrax-session";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
process.chdir(repoRoot);
if (existsSync(join(repoRoot, ".env"))) process.loadEnvFile(join(repoRoot, ".env"));

const WAIT_MS = 10 * 60_000;
const CHECK_EVERY_MS = 10_000;

// Fail before a window opens: a missing key must not cost a sign-in.
let credentials: ReturnType<typeof triggerCredentials>;
try {
  credentials = triggerCredentials(process.env);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const { token, projectRef } = credentials;
configure({ accessToken: token });

const context = await chromium.launchPersistentContext(process.env.FANTRAX_PROFILE_DIR ?? ".fantrax-profile", {
  headless: false,
  executablePath: process.env.CHROME_PATH,
  viewport: { width: 1280, height: 900 },
});
let cookie = "";
let check: CookieCheck = { ok: false, reason: "not checked" };
try {
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(FANTRAX_ROSTER_PAGE, { waitUntil: "domcontentloaded" }).catch((e: Error) => {
    console.error(`Could not open Fantrax (${e.message.split("\n")[0]}). Nothing was changed on Trigger.dev.`);
    process.exit(1);
  });
  const deadline = Date.now() + WAIT_MS;
  let asked = false;
  let lastReason = "";
  while (Date.now() < deadline) {
    cookie = cookieHeader(await context.cookies(FANTRAX_API_URL));
    // What a signed-out read returns is not verified yet: any failure counts as "not signed in yet", reason shown.
    check = await verifyFantraxCookie(cookie).catch((e: Error): CookieCheck => ({ ok: false, reason: e.message }));
    if (check.ok) break;
    if (!asked) {
      console.log("Sign in to Fantrax in the window that opened (this waits up to 10 minutes and never types anything for you).");
      asked = true;
    }
    if (check.reason !== lastReason) console.log(`  waiting: ${check.reason}`);
    lastReason = check.reason;
    await new Promise((r) => setTimeout(r, CHECK_EVERY_MS));
  }
} finally {
  await context.close();
}
if (!check.ok) {
  console.error(`No signed-in Fantrax session after 10 minutes (${check.reason}). Nothing was changed on Trigger.dev.`);
  process.exit(1);
}
const count = cookie.split("; ").length;
console.log(`Fantrax session verified: the Hawks roster read back with ${check.players} players (${count} cookies, ${cookie.length} characters; the value is not shown).`);

const how = await pushFantraxCookie(envvars, projectRef, cookie);
console.log(`FANTRAX_COOKIE ${how} on Trigger.dev Production. The next Hawks run uses it; no redeploy needed.`);

if (process.env.DATABASE_URL) {
  const { db, close } = openPostgres(process.env.DATABASE_URL);
  try {
    const n = await resolveFantraxSignIn(db, `FANTRAX_COOKIE refreshed from Kyle's PC (pnpm fantrax:cookie) at ${new Date().toISOString()}, verified by a roster read`);
    console.log(n ? `Resolved ${n} open Fantrax sign-in exception${n > 1 ? "s" : ""}: the Hawks jobs resume on their next run.` : "No open Fantrax sign-in exception to resolve.");
  } finally {
    await close();
  }
} else {
  console.log("No DATABASE_URL in .env: if the site shows a Fantrax login-required exception, resolve it there so the jobs resume.");
}
