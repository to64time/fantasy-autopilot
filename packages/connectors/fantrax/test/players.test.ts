/**
 * The free-agent pool read: rows carrying a `scorer` wherever they sit, the paging, the stop rules, and that the call
 * is a read on the allow list. Most rows are the real Oct 21 roster capture's; the last test reads Fantrax's own
 * `getPlayerStats` answer as the nightly sweep archived it on Oct 28 2026 (three of its rows).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALLOWED_METHODS, FantraxClient, PLAYER_POOL_METHOD, PlayerPoolParseError, RecordedTransport, WRITE_METHODS, fetchFreeAgents, parsePlayerPool, trimPlayerPool } from "../src";

const root = new URL("../../../../", import.meta.url).pathname;
const rows = (JSON.parse(readFileSync(root + "fixtures/hawks/fantrax/team-roster-2026-10-21.json", "utf8")).responses[0].data.tables[0].rows as Array<Record<string, unknown>>).filter((r) => r.scorer);
const page = (n: number, of: number, slice: Array<Record<string, unknown>>) => ({ tables: [{ rows: slice }], paginatedResultSet: { pageNumber: n, totalNumPages: of, totalNumResults: rows.length } });

describe("the free-agent pool", () => {
  it("reads every scorer row with its name, team and positions, once", () => {
    const p = parsePlayerPool(page(1, 1, [...rows, rows[0]!]));
    expect(p.players).toHaveLength(rows.length);
    expect(p.rows).toBe(rows.length + 1);
    expect(p).toMatchObject({ page: 1, totalPages: 1, totalResults: rows.length });
    const first = (rows[0]!.scorer as { scorerId: string; name: string }).scorerId;
    expect(p.players[0]).toMatchObject({ scorerId: first });
    expect(p.players.every((x) => x.name && x.positions.length)).toBe(true);
    // Rows nested elsewhere in the answer are found too; an answer without any is an error, not an empty pool.
    expect(parsePlayerPool({ statsTable: { list: rows.slice(0, 3) } }).players).toHaveLength(3);
    expect(() => parsePlayerPool({ tables: [{ rows: [] }] })).toThrow(PlayerPoolParseError);
  });

  it("pages until the last page or a page with nobody new; a read on the allow list", async () => {
    const half = Math.ceil(rows.length / 2);
    const transport = new RecordedTransport({ [PLAYER_POOL_METHOD]: (d: Record<string, unknown>) => (d.pageNumber === "1" ? page(1, 2, rows.slice(0, half)) : page(2, 2, rows.slice(half))) });
    const r = await fetchFreeAgents(new FantraxClient(transport, "42tulb4qmo1jpsta"), { pages: 5, perPage: half });
    expect(r.pages).toBe(2);
    expect(r.players).toHaveLength(rows.length);
    expect((transport.posts[0]!.body as { msgs: Array<{ data: Record<string, unknown> }> }).msgs[0]!.data).toMatchObject({ statusOrTeamFilter: "ALL_AVAILABLE", pageNumber: "1" });
    // Fantrax ignoring the page number: the same page twice stops the loop.
    const same = new RecordedTransport({ [PLAYER_POOL_METHOD]: page(1, 9, rows.slice(0, half)) });
    expect((await fetchFreeAgents(new FantraxClient(same, "x"), { pages: 5, perPage: half })).pages).toBe(2);
    expect(ALLOWED_METHODS.has(PLAYER_POOL_METHOD)).toBe(true);
    expect(WRITE_METHODS.has(PLAYER_POOL_METHOD)).toBe(false);
    expect(Object.keys(trimPlayerPool({ ...page(1, 1, rows), fantasyTeams: [1, 2, 3] }))).toEqual(["tables", "paginatedResultSet"]);
  });

  it("says `truncated` when the page cap ends the read with more of the pool left (audit BUG-116)", async () => {
    // 17 players, 5 a page: four pages, the last one short (2).
    const per = 5;
    const fourPages = () => new RecordedTransport({ [PLAYER_POOL_METHOD]: (d: Record<string, unknown>) => page(Number(d.pageNumber), 4, rows.slice((Number(d.pageNumber) - 1) * per, Number(d.pageNumber) * per)) });
    const cut = await fetchFreeAgents(new FantraxClient(fourPages(), "x"), { pages: 3, perPage: per });
    expect(cut).toMatchObject({ pages: 3, truncated: true, totalResults: rows.length });
    expect(cut.players).toHaveLength(3 * per);
    // Every page read, ending on Fantrax's last page or on a short page: not truncated.
    expect((await fetchFreeAgents(new FantraxClient(fourPages(), "x"), { pages: 4, perPage: per })).truncated).toBe(false);
    expect((await fetchFreeAgents(new FantraxClient(fourPages(), "x"), { pages: 9, perPage: per })).truncated).toBe(false);
    // Fantrax repeating its first page: 5 of 17 read, so the list is not the pool (audit BUG-209; it said complete).
    const same = new RecordedTransport({ [PLAYER_POOL_METHOD]: page(1, 9, rows.slice(0, per)) });
    expect((await fetchFreeAgents(new FantraxClient(same, "x"), { pages: 2, perPage: per })).truncated).toBe(true);
  });

  it("a page shorter than asked for, with more of the pool left, is truncated too (audit BUG-209)", async () => {
    // Fantrax serving 4 a page where 100 were asked for (it served 100 on Oct 28 2026; 50 would end the read at once).
    const short = new RecordedTransport({ [PLAYER_POOL_METHOD]: (d: Record<string, unknown>) => page(Number(d.pageNumber), 5, rows.slice((Number(d.pageNumber) - 1) * 4, Number(d.pageNumber) * 4)) });
    const r = await fetchFreeAgents(new FantraxClient(short, "x"), { pages: 3, perPage: 100 });
    expect(r).toMatchObject({ pages: 1, totalResults: rows.length, truncated: true });
    expect(r.players).toHaveLength(4);
  });

  it("reads Fantrax's real answer: rows under statsTable, the paging, \"(N/A)\" as no NBA team", () => {
    const real = JSON.parse(readFileSync(root + "fixtures/hawks/fantrax/players-2026-10-29.json", "utf8")).data;
    const p = parsePlayerPool(real);
    expect(p).toMatchObject({ rows: 3, page: 1, totalPages: 8, totalResults: 743 });
    expect(p.players.map((x) => [x.scorerId, x.name, x.nbaTeam, x.positions.join("/")])).toEqual([
      ["06ccy", "Jalen Pickett", "LAC", "G"],
      ["06cce", "Jalen Hood-Schifino", undefined, "G"],
      ["06cdc", "Jalen Wilson", "ATL", "F"],
    ]);
    expect(p.players[1]!.tag?.label).toBe("Inactive");
    expect(p.players.every((x) => x.minorsEligible)).toBe(true);
  });
});
