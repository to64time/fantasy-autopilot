/**
 * No file under `app/` is a server-action module (audit S-09, Dec 17 2026). The Dec 1 audit took `"use server"` off
 * every actions file, because a server action can be called with its id by a POST to the public /login path and none
 * checks the session; a file added on Dec 6 had the directive back, since nothing tested for it. The sign-in form's
 * own action (inside `app/login/page.tsx`, it runs before there is a session) is the only one.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..", "app");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : []));
}

/** A directive is a statement of its own: the quoted words, then an optional semicolon, alone on a line. */
const DIRECTIVE = /^\s*(["'])use server\1;?\s*$/m;

describe("server actions", () => {
  it("only the sign-in page has a \"use server\" directive", () => {
    const all = files(APP);
    expect(all.length).toBeGreaterThan(40);
    const withDirective = all.filter((f) => DIRECTIVE.test(readFileSync(f, "utf8"))).map((f) => relative(APP, f));
    expect(withDirective).toEqual(["login/page.tsx"]);
  });
  it("finds a directive at the top of a file and inside a function, not in a comment's sentence", () => {
    expect(DIRECTIVE.test('"use server";\nexport async function a() {}')).toBe(true);
    expect(DIRECTIVE.test("async function a() {\n  'use server'\n}")).toBe(true);
    expect(DIRECTIVE.test('// Not a "use server" module (audit, Dec 1 2026)')).toBe(false);
  });
});
