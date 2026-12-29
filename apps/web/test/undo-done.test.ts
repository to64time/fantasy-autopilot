/**
 * Undo on a Done tapped by mistake (audit Dec 22 2026, U-08; Kyle's card Dec 22 2026, "Undo for 24 hours"): the Done's
 * answer carries an Undo button, the move's page has one for 24 hours, and either puts the by-hand card back.
 */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type Db, history, leagues, recordIntent } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";

vi.stubGlobal("React", React);
const h = vi.hoisted(() => ({ db: undefined as unknown, redirects: [] as string[] }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    h.redirects.push(url);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/db", () => ({ db: () => h.db }));
const { Flash } = await import("../components/Flash");
const { UndoDoneButton } = await import("../components/DecisionButtons");
const { decideMove, undoDoneMove } = await import("../app/actions");

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await openMemoryDb());
  h.db = db;
  await db.insert(leagues).values({ id: "hypeseason", name: "H", sport: "nfl", platform: "yahoo", settings: {} });
});
afterAll(async () => close());

const byHand = async (n: number) => (await recordIntent(db, { leagueId: "hypeseason", period: { season: 2026, week: 16 }, type: "add_drop", payload: { n }, actor: "planner", firstStep: { to: "alerted", actor: "notifier" } })).action.id;
const formOf = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};
/** Run a form action and return where it sent Kyle. */
async function run(action: (f: FormData) => Promise<void>, entries: Record<string, string>): Promise<URL> {
  await expect(action(formOf(entries))).rejects.toThrow("NEXT_REDIRECT");
  return new URL(h.redirects.at(-1)!, "https://site.example");
}
const spOf = (url: URL) => Object.fromEntries(url.searchParams);

describe("Undo on a Done (audit U-08)", () => {
  it("a Done's answer carries an Undo for that move, and Undo puts the card back on the to-do", async () => {
    const id = await byHand(1);
    const afterDone = await run(decideMove, { id, decision: "done", back: "/l/hypeseason" });
    expect(afterDone.pathname).toBe("/l/hypeseason");
    expect(afterDone.searchParams.get("undo")).toBe(id);
    expect(afterDone.searchParams.get("flash")).toMatch(/^Marked done: you made it yourself\. Tapped it by mistake\?/);
    const html = renderToStaticMarkup(React.createElement(Flash, { sp: spOf(afterDone) }));
    expect(html).toContain('action="/api/act/undoDoneMove"');
    expect(html).toContain(`name="id" value="${id}"`);
    expect(html).toContain(">Undo</button>");
    // The flash's Undo names no page: it lands on the to-do, where the card is again.
    const afterUndo = await run(undoDoneMove, { id });
    expect(afterUndo.pathname).toBe("/");
    expect(spOf(afterUndo)).toMatchObject({ flash: "Undone: it is back on your to-do, not made yet.", tone: "good" });
    expect((await history(db, id)).map((e) => e.toStatus)).toEqual(["proposed", "alerted", "reported_done", "alerted"]);
    // Its answer has no Undo of its own.
    expect(renderToStaticMarkup(React.createElement(Flash, { sp: spOf(afterUndo) }))).not.toContain("undoDoneMove");
  });

  it("no Undo on any other answer, a refused one, or an address that does not name a move", async () => {
    const skip = await byHand(2);
    expect((await run(decideMove, { id: skip, decision: "reject", back: "/" })).searchParams.get("undo")).toBeNull();
    const bad = renderToStaticMarkup(React.createElement(Flash, { sp: { flash: "That move was already handled.", tone: "bad", undo: skip } }));
    expect(bad).not.toContain("undoDoneMove");
    expect(bad).toContain('<p class="flash bad" role="alert">');
    expect(renderToStaticMarkup(React.createElement(Flash, { sp: { flash: "Marked done.", tone: "good", undo: "x\" onmouseover=\"alert(1)" } }))).not.toContain("undoDoneMove");
    const refused = await run(undoDoneMove, { id: skip, back: "/l/hypeseason" });
    expect(spOf(refused)).toMatchObject({ flash: "Nothing to undo: it is cancelled.", tone: "bad" });
    expect((await run(undoDoneMove, { back: "/" })).searchParams.get("flash")).toBe("That button did not say which move.");
  });

  it("the move's page shows Undo Done only while it is open", () => {
    // A fixed clock a day before `until` (audit Dec 27 2026, BUG-035): `when()` shows the weekday form only within 6 days
    // of now, so on the real clock this failed from Tue Dec 29 2026 10:00 AM PST.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T18:00:00Z"));
    try {
      expect(renderToStaticMarkup(React.createElement(UndoDoneButton, { actionId: "a1", until: undefined, back: "/l/hypeseason/activity/a1" }))).toBe("");
      const open = renderToStaticMarkup(React.createElement(UndoDoneButton, { actionId: "a1", until: new Date("2026-12-23T18:00:00Z"), back: "/l/hypeseason/activity/a1" }));
      expect(open).toContain('action="/api/act/undoDoneMove"');
      expect(open).toContain('name="back" value="/l/hypeseason/activity/a1"');
      expect(open).toContain(">Undo Done</button>");
      expect(open).toMatch(/open until Wed 10:00 AM/);
    } finally {
      vi.useRealTimers();
    }
  });
});
