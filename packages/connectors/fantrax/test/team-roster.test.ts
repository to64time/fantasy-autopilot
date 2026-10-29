import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FantraxClient, RecordedTransport, TeamRosterUnsupportedError, fetchRosterInfo, fetchTeamRoster, fetchTeamRosterInfo, trimRosterInfo } from "../src";

const captured = JSON.parse(readFileSync(new URL("../../../../fixtures/hawks/fantrax/team-roster-2026-10-21.json", import.meta.url), "utf8"));
const myData = captured.responses[0].data;

describe("fetchTeamRoster", () => {
  it("sends the teamId and accepts the roster only when the response names that team", async () => {
    const transport = new RecordedTransport({
      getTeamRosterInfo: (data: Record<string, unknown>) => {
        const d = JSON.parse(JSON.stringify(myData));
        d.displayedSelections.displayedFantasyTeamId = data.teamId; // a Fantrax that honours the parameter
        return d;
      },
    });
    const roster = await fetchTeamRoster(new FantraxClient(transport, "42tulb4qmo1jpsta"), "other-team");
    expect(roster.teamId).toBe("other-team");
    const sent = transport.posts[0]!.body as { msgs: Array<{ data: Record<string, unknown> }> };
    expect(sent.msgs[0]!.data).toMatchObject({ teamId: "other-team" });
  });
  it("refuses a response for a different team (the parameter was ignored)", async () => {
    const transport = new RecordedTransport({ getTeamRosterInfo: () => myData });
    await expect(fetchTeamRoster(new FantraxClient(transport, "42tulb4qmo1jpsta"), "other-team")).rejects.toBeInstanceOf(TeamRosterUnsupportedError);
  });
  it("fetchRosterInfo / fetchTeamRosterInfo hand back the raw response beside the roster, and trimRosterInfo keeps the rows", async () => {
    const transport = new RecordedTransport({
      getTeamRosterInfo: (data: Record<string, unknown>) => {
        const d = JSON.parse(JSON.stringify(myData));
        if (data.teamId) d.displayedSelections.displayedFantasyTeamId = data.teamId;
        return d;
      },
    });
    const client = new FantraxClient(transport, "42tulb4qmo1jpsta");
    const mine = await fetchRosterInfo(client);
    expect(mine.roster.teamId).toBe("ey8ec4urmo1jpsti");
    expect((mine.data as { tables: unknown[] }).tables).toHaveLength(1);
    const theirs = await fetchTeamRosterInfo(client, "other-team");
    expect(theirs.roster.teamId).toBe("other-team");
    const trimmed = trimRosterInfo(mine.data);
    expect(Object.keys(trimmed)).toContain("tables");
    expect(Object.keys(trimmed)).toContain("displayedSelections");
    expect(Object.keys(trimmed)).not.toContain("fantasyTeams");
    expect(Object.keys(trimmed)).not.toContain("displayedLists");
    expect(Object.keys(trimmed)).toContain("draftPicksData"); // read since Oct 28 2026 (other teams' picks); small
    // The Hawks' 33 picks, seven drafts out, by original owner: the same list as FODS's My Team page of Oct 20 2026.
    expect(mine.roster.picks).toHaveLength(33);
    expect(mine.roster.picks.filter((p) => p.year === 2027 && p.round === 1).map((p) => p.from)).toEqual(["ATL", "CLE", "LAC", "MIA"]);
    expect(mine.roster.picks.filter((p) => p.round === 1)).toHaveLength(15);
    expect(mine.roster.picks[0]).toMatchObject({ year: 2027, round: 1, from: "ATL", fromTeamId: "ey8ec4urmo1jpsti", fromName: "Atlanta Hawks" });
    expect(mine.roster.picks.at(-1)).toMatchObject({ year: 2033, round: 2, from: "LAL" });
    const rows = (trimmed.tables as Array<{ rows: Array<{ actions?: unknown[] }> }>)[0]!.rows;
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.filter((r) => Array.isArray(r.actions)).length).toBeGreaterThan(10); // the swap control, the lock heuristic's evidence
    expect(JSON.stringify(trimmed).length).toBeLessThan(JSON.stringify(mine.data).length / 2);
  });
});
