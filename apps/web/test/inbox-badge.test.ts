/**
 * The app icon's badge on the inbox is everything that waits on Kyle, whichever tab is open (audit BUG-149: a league's
 * tab set it to that league's own count).
 */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { leagues, recordIntent, transition, waitingOnKyleCount } from "@fa/db";
import { openMemoryDb } from "@fa/db/testing";

// Vitest compiles the components' JSX to React.createElement (Next uses the automatic runtime), so React is a global here.
vi.stubGlobal("React", React);
const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({ db: () => holder.db }));
// The client components are stand-ins: the badge prints the count it was given.
vi.mock("@/components/EnablePush", () => ({ AppBadge: ({ count }: { count?: number }) => React.createElement("i", { "data-badge": String(count) }) }));
vi.mock("@/components/NavLinks", () => ({ NavLinks: ({ links }: { links: Array<{ label: string }> }) => React.createElement("i", { "data-links": links.map((l) => l.label).join("|") }) }));
vi.mock("@/components/TodoList", () => ({ TodoList: ({ needsYou }: { needsYou: unknown[] }) => React.createElement("i", { "data-needs": String(needsYou.length) }) }));
vi.mock("@/components/Flash", () => ({ Flash: () => null }));
const { Inbox } = await import("../components/Inbox");

describe("the inbox's app badge (audit BUG-149)", () => {
  it("is the total on a league's tab, not that league's count", async () => {
    const { db, close } = await openMemoryDb();
    holder.db = db;
    await db.insert(leagues).values([
      { id: "hypeseason", name: "HypeSeason", sport: "nfl", platform: "yahoo" },
      { id: "hawks", name: "Hawks", sport: "nba", platform: "fantrax" },
    ]);
    const wait = async (leagueId: string, n: number) => {
      const r = await recordIntent(db, { leagueId, period: { season: 2026, week: 8 }, type: "trade_propose", payload: { n }, actor: "planner" });
      await transition(db, { actionId: r.action.id, from: "proposed", to: "alerted", actor: "notifier" });
    };
    await wait("hypeseason", 1);
    await wait("hypeseason", 2);
    await wait("hawks", 3);
    expect(await waitingOnKyleCount(db)).toBe(3);
    const hawks = renderToStaticMarkup(await Inbox({ leagueId: "hawks", sp: {} }));
    expect(hawks).toContain('data-needs="1"'); // the tab lists the Hawks' one
    expect(hawks).toContain('data-badge="3"'); // the icon counts all three
    expect(renderToStaticMarkup(await Inbox({ sp: {} }))).toContain('data-badge="3"');
    // The team tabs' INBOX count is the all-league one on every inbox tab, as on the team pages (audit BUG-231).
    expect(hawks).toContain("INBOX · 3");
    expect(renderToStaticMarkup(await Inbox({ sp: {} }))).toContain("INBOX · 3");
    await close();
  });
});
