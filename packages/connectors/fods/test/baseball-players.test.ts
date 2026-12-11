import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "node-html-parser";
import { describe, expect, it } from "vitest";
import { RecordedBrowser, findBaseballFreeAgent, parsePlayerDatabase, playerDatabaseUrl } from "../src";

const ROOT = resolve(import.meta.dirname, "../../../..");
const html = readFileSync(resolve(ROOT, "fixtures/baseball/fods/player-database-2026-12-11.html"), "utf8");
const root = parse(html);
const medina = root.querySelector("#fa-medina")!.outerHTML;
const ketel = root.querySelector("#all-ketel")!.outerHTML;

describe("FODS's baseball Player Database", () => {
  it("reads free agents: id, name, MiLB badge, position, org, status", () => {
    const page = parsePlayerDatabase(medina);
    expect(page.total).toBe(14);
    expect(page.rows).toHaveLength(3);
    expect(page.rows[1]).toEqual({ id: "b7010f36-562a-4a89-a3be-65e53904a6a6", name: "Albert Medina", milb: true, positions: ["OF"], mlbOrg: "ARI", owned: false, status: "Available" });
    expect(page.rows[0]!.mlbOrg).toBe("(N/A)");
  });

  it("reads an owned player's team, owner and contract", () => {
    const [free, marte] = parsePlayerDatabase(ketel).rows;
    expect(free!.owned).toBe(false);
    expect(marte).toEqual({
      id: "e3a4d6f2-a639-4d7d-9fb3-a5585f5bc465", name: "Ketel Marte", milb: false, positions: ["2B", "DH"], mlbOrg: "ARI", owned: true, status: "Active (26-Man)",
      team: { id: "1db017ca-548e-4e3c-a419-863e4981d64d", name: "Gwinnett Stripers" }, owner: "to64time", contract: 15_200_000, signedThru: 2029,
    });
  });

  it("finds a free agent by name; an owned player or nobody is not one", async () => {
    const b = new RecordedBrowser({
      [playerDatabaseUrl({ q: "Albert Medina" })]: medina,
      [playerDatabaseUrl({ q: "Ketel Marte" })]: ketel,
      [playerDatabaseUrl({ q: "Luis Medina" })]: "<main><table><tbody></tbody></table></main>",
      [playerDatabaseUrl({ q: "Medina" })]: medina,
    });
    expect((await findBaseballFreeAgent(b, { name: "Albert Medina" })).found?.id).toBe("b7010f36-562a-4a89-a3be-65e53904a6a6");
    expect((await findBaseballFreeAgent(b, { name: "Ketel Marte" })).owned?.team?.name).toBe("Gwinnett Stripers");
    const none = await findBaseballFreeAgent(b, { name: "Luis Medina" });
    expect(none.found).toBeUndefined();
    expect(none.searched).toHaveLength(2);
    expect(b.posts).toEqual([]);
  });

  it("asks for one league, the search and the ownership", () => {
    expect(playerDatabaseUrl({ q: "José Ramírez", status: "fa" })).toBe(
      "https://frontofficedynastysports.com/baseball/player-database?league_id=22222222-2222-2222-2222-222222222222&status=fa&pos=&q=Jos%C3%A9+Ram%C3%ADrez",
    );
  });
});
