/**
 * The League talk panel dates a deal and an agents' post by Kyle's Pacific day, not UTC's (audit BUG-150: a 6 PM PST
 * post showed tomorrow's date).
 */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LeagueTalk as Talk } from "../lib/league-talk";

// Vitest compiles the component's JSX to React.createElement (Next uses the automatic runtime), so React is a global here.
vi.stubGlobal("React", React);
vi.mock("@/app/l/[league]/league/actions", () => ({ likeTalkPostAction: async () => undefined }));
const { LeagueTalk } = await import("../components/LeagueTalk");

describe("League talk days (audit BUG-150)", () => {
  it("renders an evening-PST post under its Pacific day", () => {
    // 6:00 PM PST on Nov 18 is 02:00 UTC on Nov 19.
    const at = "2026-11-19T02:00:00.000Z";
    const talk: Talk = {
      generatedAt: "2026-11-19T03:00:00.000Z",
      since: "2026-11-05",
      days: 14,
      posts: [],
      teams: [{ teamId: "n506h542mo1jpstj", name: "Boston Celtics", owners: ["sam"], posts: 1, lastAt: at, shopping: [], needs: [], offers: [], openToAll: false, deals: [{ at, text: "Finalized: Kuzma to Boston", players: ["Kyle Kuzma"], postId: "p1" }], dms: 0 }],
      unmatchedOwners: [],
      channels: [],
      agentPosts: [{ at, text: "Agent: a guard is available", players: [], postId: "p2" }],
      notes: [],
    };
    const html = renderToStaticMarkup(React.createElement(LeagueTalk, { talk, at: new Date(at), league: "hawks", myTeamId: "ey8ec4urmo1jpsti", openIdeas: [], liked: new Set<string>() }));
    expect(html).toContain("2026-11-18: Kyle Kuzma");
    expect(html).toMatch(/the newest, 2026-11-18: /);
    expect(html).not.toContain("2026-11-19");
  });

  afterEach(() => vi.useRealTimers());

  it("links a post that offers a trade to its Trades page, and says when Kyle replied (Nov 25 2026)", () => {
    // The page shows a time within the week by its weekday (`when`, against the clock): the clock is the read's.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T20:00:00.000Z"));
    const at = "2026-11-24T17:16:00.000Z";
    const post = { id: "D0MEMPHISDM001:1795540560.000100", at, channel: { id: "D0MEMPHISDM001", kind: "dm" as const }, kind: "dm" as const, author: "Memphis Grizzlies (Commish)", teamId: "mem", teamName: "Memphis Grizzlies", mine: false, text: "Fox for Kuzma?", shopping: [], wants: [], mentions: [], needs: [], offers: [], openToAll: false, unmatched: [] };
    const talk: Talk = {
      generatedAt: "2026-11-25T20:00:00.000Z",
      since: "2026-10-26",
      days: 30,
      posts: [post],
      teams: [],
      unmatchedOwners: [],
      channels: [],
      agentPosts: [],
      notes: [],
      offers: [{ id: post.id, at, channel: post.channel, kind: "dm", teamId: "mem", teamName: "Memphis Grizzlies", author: post.author, text: post.text, versions: [{ give: ["kuzma"], get: ["fox"], givePicks: [], getPicks: [], giveNames: ["Kyle Kuzma"], getNames: ["De'Aaron Fox"], unresolvedPicks: [] }], notes: [], unresolved: [], typos: [], reply: { id: "D0MEMPHISDM001:1795633980.000100", at: "2026-11-25T19:13:00.000Z", text: "no thanks" } }],
    };
    const html = renderToStaticMarkup(React.createElement(LeagueTalk, { talk, at: new Date("2026-11-25T20:00:00.000Z"), league: "hawks", myTeamId: "ey8ec4urmo1jpsti", openIdeas: [], liked: new Set<string>() }));
    expect(html).toContain("Trade offer");
    expect(html).toContain('href="/l/hawks/trades?team=mem&amp;give=kuzma&amp;get=fox&amp;offer=D0MEMPHISDM001%3A1795540560.000100#offer"');
    expect(html).toContain("you replied Wed 11:13 AM");
  });
});
