/** ESPN's per-player news (the athlete overview), on Nikola Topic's real overview of Nov 22 2026. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { espnAthleteOverviewUrl, parseEspnAthleteNews } from "../src/index";

const overview = JSON.parse(readFileSync(new URL("../../../fixtures/ingest/nba/espn-athlete-overview-5159925.json", import.meta.url), "utf8"));

describe("parseEspnAthleteNews", () => {
  it("reads every item newest first, with ESPN's headline, description, time and story link", () => {
    const items = parseEspnAthleteNews(overview)!;
    expect(items).toHaveLength(12);
    expect(items[0]).toMatchObject({ type: "HeadlineNews", headline: "Thunder decline option for oft-injured ex-lottery pick Nikola Topic", published: "2026-11-02T02:34:08.000Z" });
    expect(items[0]!.description).toMatch(/^The Thunder declined to pick up Nikola Topic's option for next season/);
    expect(items[0]!.url).toMatch(/^https:\/\/www\.espn\.com\/nba\/story\//);
    expect(items.map((x) => x.published)).toEqual([...items.map((x) => x.published)].sort().reverse());
  });
  it("an answer without a news list is not read as no news", () => {
    expect(parseEspnAthleteNews({ statistics: {} })).toBeUndefined();
    expect(parseEspnAthleteNews({ news: [{ headline: "", published: "x" }] })).toEqual([]);
  });
  it("the overview's address", () => {
    expect(espnAthleteOverviewUrl("5159925")).toBe("https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/5159925/overview");
  });
});
