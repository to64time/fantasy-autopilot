/** Fantrax's injury tags on the roster rows (`scorer.icons`), as seen on Kyle's reads of Oct 22-24 2026. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fantraxTag, parseRosterInfo } from "../src/index";

describe("fantraxTag", () => {
  it("reads the three tag types seen on Kyle's roster; news, free-agent and trade-block icons are not tags", () => {
    expect(fantraxTag([{ typeId: "1", tooltip: "Hamstring - Game-time decision - Expected return Oct 24" }])).toEqual({ status: "GTD", label: "Hamstring - Game-time decision - Expected return Oct 24" });
    expect(fantraxTag([{ typeId: "30", tooltip: "Back - Out Indefinitely - Expected return Oct 26" }])?.status).toBe("OUT");
    expect(fantraxTag([{ typeId: "7", tooltip: "Inactive" }])).toEqual({ status: "OUT", label: "Inactive" });
    expect(fantraxTag([{ typeId: "9", tooltip: "Oct 16, 1:43 PM: Dickinson was waived by the Pelicans on..." }, { typeId: "3", tooltip: "Free Agent" }, { typeId: "35", tooltip: "On this team's trade block" }])).toBeUndefined();
    // A news blurb that merely mentions "out" is not a tag.
    expect(fantraxTag([{ typeId: "14", tooltip: "Oct 22, 10:18 AM: Achiuwa - out of the rotation? He played 12 minutes" }])).toBeUndefined();
    expect(fantraxTag(undefined)).toBeUndefined();
  });
  it("an unknown icon type counts when its tooltip names a status; two tags at once, the stricter wins", () => {
    expect(fantraxTag([{ typeId: "2", tooltip: "Ankle - Day-to-Day - Expected return Oct 25" }])?.status).toBe("GTD");
    expect(fantraxTag([{ typeId: "31", tooltip: "Conduct - Suspended - Expected return Oct 30" }])?.status).toBe("OUT");
    expect(fantraxTag([{ typeId: "1", tooltip: "Hamstring - Game-time decision" }, { typeId: "30", tooltip: "Hamstring - Out Indefinitely" }])?.status).toBe("OUT");
  });
  it("parseRosterInfo carries the tag on the player", () => {
    const root = new URL("../../../../", import.meta.url).pathname;
    const data = JSON.parse(readFileSync(root + "fixtures/hawks/fantrax/team-roster-2026-10-21.json", "utf8")).responses[0].data;
    const row = data.tables[0].rows.find((r: { scorer?: unknown }) => r.scorer);
    row.scorer.icons = [...(row.scorer.icons ?? []), { typeId: "30", tooltip: "Back - Out Indefinitely - Expected return Oct 26" }];
    const p = parseRosterInfo(data).players.find((x) => x.scorerId === row.scorer.scorerId);
    expect(p?.tag).toEqual({ status: "OUT", label: "Back - Out Indefinitely - Expected return Oct 26" });
  });
});
