/**
 * Real-NBA contract news from Fantrax's news lines: the classifier on the words Fantrax really showed (the archived
 * roster reads of Oct 23 - Nov 22 2026), the stamp's day, and the per-player log the contracts board shows.
 */
import { describe, expect, it } from "vitest";
import { classifyContractNote, contractNewsFromReads, noteDay } from "../src/nba";

describe("classifyContractNote, on Fantrax's real lines", () => {
  const cases: Array<[string, string | undefined]> = [
    ["The Bulls exercised Essengue's team...", "option-exercised"],
    ["The Nets exercised Wolf's team option...", "option-exercised"],
    ["Washington exercised the third-year...", "option-exercised"],
    ["The Nuggets declined Holmes' $5.55...", "option-declined"],
    ["Shannon's contract option for next...", "option"],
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
