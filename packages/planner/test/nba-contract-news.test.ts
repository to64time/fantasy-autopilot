/**
 * Real-NBA contract news from Fantrax's news lines: the classifier on the words Fantrax really showed (the archived
 * roster reads of Oct 23 - Nov 22 2026), the stamp's day, and the per-player log the contracts board shows.
 */
import { readFileSync } from "node:fs";
import { parseEspnAthleteNews } from "@fa/ingest";
import { describe, expect, it } from "vitest";
import { classifyContractNote, contractNewsFromEspn, contractNewsFromReads, mergeContractNews, noteDay } from "../src/nba";

describe("classifyContractNote, on Fantrax's real lines", () => {
  const cases: Array<[string, string | undefined]> = [
    ["The Bulls exercised Essengue's team...", "option-exercised"],
    ["The Nets exercised Wolf's team option...", "option-exercised"],
    ["Washington exercised the third-year...", "option-exercised"],
    ["The Nuggets declined Holmes' $5.55...", "option-declined"],
    ["Shannon's contract option for next...", "option"],
    // ESPN's headline forms (present tense).
    ["Thunder decline option for oft-injured ex-lottery pick Nikola Topic", "option-declined"],
    ["The Thunder declined to pick up Nikola Topic's option for next season", "option-declined"],
    ["Bulls exercise fourth-year option on Matas Buzelis", "option-exercised"],
    ["Spurs pick up options on Castle, Harper", "option-exercised"],
    ["Bates was waived by the Jazz on...", "waived"],
    ["The Knicks plan to waive McCullar on...", "waived"],
    ["Gilbert (knee) was waived by the Hawks...", "waived"],
    ["The Suns claimed Timme off waivers...", "signed"],
    ["Ingram was converted to a two-way...", "two-way"],
    ["Knecht has agreed to a two-way contract...", "two-way"],
    ["Bufkin is signing a two-way contract...", "two-way"],
    ["Nance signed a two-way deal with the...", "two-way"],
    ["Reeves signed with Serbian club...", "overseas"],
    ["Hayes agreed to a contract with FC...", "overseas"],
    ["Olynyk signed a contract with BC Roma...", "overseas"],
    ["Powell will sign a deal with Turkish...", "overseas"],
    ["Kayil signed a five-year deal with Alba...", "overseas"],
    ["Plumlee agreed to a contract with the...", "signed"],
    ["Konchar signed a contract Thursday with...", "signed"],
    ["Payne signed a one-year contract with...", "signed"],
    ["Beekman had his Exhibit 10 contract...", "signed"],
    // Not contract moves: injuries, games, G-League assignments, a status in parentheses.
    ["Topic (back) will remain on the...", undefined],
    ["Topic (hip) is listed as out for...", undefined],
    ["Topic finished with eight points (4-6...", undefined],
    ["The Thunder assigned Topic (back) to...", undefined],
    ["Topic was recalled from the Oklahoma...", undefined],
    ["Youngblood (ankle/two-way player) is...", undefined],
    ["Alexander (knee/two-way) has been ruled...", undefined],
    ["The Thunder are no longer signing...", undefined],
    ["Charlotte assigned Steinbach to the G...", undefined],
  ];
  it.each(cases)("%s → %s", (text, kind) => expect(classifyContractNote(text)).toBe(kind));
});

describe("noteDay", () => {
  it("takes the read's year, or the year before for a later month", () => {
    expect(noteDay("Oct 20, 11:47 AM", new Date("2026-10-23T16:00:00Z"))).toBe("2026-10-20");
    expect(noteDay("Dec 30, 9:05 PM", new Date("2027-01-02T16:00:00Z"))).toBe("2026-12-30");
    expect(noteDay("Sometime", new Date("2026-10-23T16:00:00Z"))).toBeUndefined();
  });
});

describe("contractNewsFromReads", () => {
  it("each contract note once, from its first read, newest first; injury notes left out", () => {
    const reads = [
      { at: new Date("2026-10-23T16:00:00Z"), players: [{ id: "06v5u", notes: [{ stamp: "Oct 20, 11:47 AM", text: "The Bulls exercised Essengue's team..." }] }, { id: "06mk4", notes: [{ stamp: "Oct 21, 3:13 PM", text: "Topic (back) won't play in Thursday's..." }] }] },
      { at: new Date("2026-10-24T16:00:00Z"), players: [{ id: "06v5u", notes: [{ stamp: "Oct 20, 11:47 AM", text: "The Bulls exercised Essengue's team..." }] }] },
      { at: new Date("2026-11-21T16:00:00Z"), players: [{ id: "06v5u", notes: [{ stamp: "Nov 20, 9:00 AM", text: "Essengue signed a contract extension..." }] }] },
    ];
    const news = contractNewsFromReads(reads);
    expect(Object.keys(news)).toEqual(["06v5u"]);
    expect(news["06v5u"]!.map((n) => [n.date, n.kind, n.seenAt])).toEqual([
      ["2026-11-20", "extension", "2026-11-21T16:00:00.000Z"],
      ["2026-10-20", "option-exercised", "2026-10-23T16:00:00.000Z"],
    ]);
  });
});

describe("ESPN's headline news (Kyle: \"Add ESPN nightly\")", () => {
  const items = parseEspnAthleteNews(JSON.parse(readFileSync(new URL("../../../fixtures/ingest/nba/espn-athlete-overview-5159925.json", import.meta.url), "utf8")))!;
  const seen = new Date("2026-11-23T06:00:00Z");

  it("Topic's declined option, which Fantrax never showed: dated in Pacific time, ESPN's story linked; his surgery and debut left out", () => {
    const notes = contractNewsFromEspn(items, "Nikola Topic", seen);
    expect(notes).toEqual([{ date: "2026-11-01", stamp: "Nov 1, 6:34 PM", kind: "option-declined", text: "Thunder decline option for oft-injured ex-lottery pick Nikola Topic", seenAt: "2026-11-23T06:00:00.000Z", source: "espn", url: expect.stringMatching(/thunder-decline-option/) }]);
  });

  it("an item that does not name him is not his news (a trade of others he appears beside)", () => {
    const other = [{ id: "x", headline: "Bucks acquire Smith from the Thunder", description: "Milwaukee traded two seconds.", published: "2026-11-20T18:00:00Z" }];
    expect(contractNewsFromEspn(other, "Nikola Topic", seen)).toEqual([]);
    expect(contractNewsFromEspn(other, "Jalen Smith", seen).map((n) => n.kind)).toEqual(["traded"]);
  });

  it("finds a surname with an apostrophe, straight or curly, and a possessive (audit BUG-223)", () => {
    const at = "2026-11-20T18:00:00Z";
    expect(contractNewsFromEspn([{ id: "1", headline: "Suns waive Royce O'Neale", published: at }], "Royce O'Neale", seen).map((n) => n.kind)).toEqual(["waived"]);
    expect(contractNewsFromEspn([{ id: "2", headline: "Suns waive Royce O’Neale", published: at }], "Royce O'Neale", seen).map((n) => n.kind)).toEqual(["waived"]);
    expect(contractNewsFromEspn([{ id: "3", headline: "The Thunder declined to pick up O'Neale's option", published: at }], "Royce O'Neale", seen).map((n) => n.kind)).toEqual(["option-declined"]);
    // A possessive of a plain surname is still his.
    expect(contractNewsFromEspn([{ id: "4", headline: "The Thunder declined to pick up Topic's option", published: at }], "Nikola Topic", seen).map((n) => n.kind)).toEqual(["option-declined"]);
  });

  it("merges ESPN's with Fantrax's by player, newest first, ESPN's first on the same day", () => {
    const fantrax = { a: [{ date: "2026-11-01", stamp: "Nov 1, 9:00 AM", kind: "option" as const, text: "Topic's contract option...", seenAt: "2026-11-01T17:00:00.000Z" }, { date: "2026-10-20", stamp: "Oct 20, 9:00 AM", kind: "signed" as const, text: "x", seenAt: "2026-10-21T17:00:00.000Z" }] };
    const espn = { a: contractNewsFromEspn(items, "Nikola Topic", seen), b: contractNewsFromEspn(items, "Nikola Topic", seen) };
    const m = mergeContractNews(fantrax, espn);
    expect(m.a!.map((n) => [n.date, n.source ?? "fantrax"])).toEqual([["2026-11-01", "espn"], ["2026-11-01", "fantrax"], ["2026-10-20", "fantrax"]]);
    expect(Object.keys(m).sort()).toEqual(["a", "b"]);
  });
});
