import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FantraxClient, RecordedTransport, TeamRosterUnsupportedError, fetchTeamRoster } from "../src";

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
});
