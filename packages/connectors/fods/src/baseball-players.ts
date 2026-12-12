/**
 * FODS's baseball Player Database (`/baseball/player-database`, read Dec 11 2026 in Kyle's signed-in browser pane):
 * every player in one league and who owns him, 50 to a page, searchable by name, position and ownership. Gwinnett's
 * pickups read it to confirm a free agent before his bid is proposed (docs/BASEBALL-LINEUPS.md): the projection model's
 * list of free agents is not FODS's (Dec 11 2026: some of its top names are not in AAA's free-agent pool at all).
 * Reads only.
 */
import { type HTMLElement, parse } from "node-html-parser";
import { FODS_ORIGIN, type FodsBrowser, LoginRequiredError, isSignInPage } from "./browser";

export const AAA_LEAGUE_ID = "22222222-2222-2222-2222-222222222222";

export function playerDatabaseUrl(input: { leagueId?: string; q?: string; status?: "" | "fa" | "owned"; pos?: string; page?: number }): string {
  const u = new URL("/baseball/player-database", FODS_ORIGIN);
  u.searchParams.set("league_id", input.leagueId ?? AAA_LEAGUE_ID);
  u.searchParams.set("status", input.status ?? "");
  u.searchParams.set("pos", input.pos ?? "");
  u.searchParams.set("q", input.q ?? "");
  if (input.page && input.page > 1) u.searchParams.set("page", String(input.page));
  return u.toString();
}

export interface PlayerDatabaseRow {
  /** FODS player uuid. */
  id: string;
  name: string;
  /** The MiLB badge. */
  milb: boolean;
  positions: string[];
  /** The MLB organization as FODS shows it ("ARI", "(N/A)"). */
  mlbOrg?: string;
  owned: boolean;
  /** "Available" for a free agent; "Active (26-Man)" and the like for an owned player. */
  status: string;
  team?: { id: string; name: string };
  owner?: string;
  /** Dollars a year, when owned. */
  contract?: number;
  signedThru?: number;
}

export interface PlayerDatabasePage {
  rows: PlayerDatabaseRow[];
  /** "of 14 players". */
  total?: number;
}

const text = (e: HTMLElement | null | undefined) => (e?.text ?? "").replace(/\s+/g, " ").trim();
const dash = (s: string) => (s === "—" || s === "-" || s === "" ? undefined : s);

export function parsePlayerDatabase(html: string, root: HTMLElement = parse(html)): PlayerDatabasePage {
  const rows: PlayerDatabaseRow[] = [];
  for (const tr of root.querySelectorAll("table tbody tr")) {
    const td = tr.querySelectorAll("td");
    const link = td[0]?.querySelector('a[href*="/baseball/player/"]');
    const id = link?.getAttribute("href")?.match(/\/baseball\/player\/([0-9a-f-]{36})/)?.[1];
    if (!id || td.length < 4) continue;
    const teamLink = td[4]?.querySelector('a[href*="/baseball/roster/"]');
    const teamId = teamLink?.getAttribute("href")?.match(/\/baseball\/roster\/([0-9a-f-]{36})/)?.[1];
    const contract = Number(text(td[6]).replace(/[$,]/g, ""));
    const thru = Number(text(td[7]));
    const org = dash(text(td[2]));
    const owner = dash(text(td[5]));
    rows.push({
      id,
      name: text(link),
      milb: !!td[0]!.querySelector(".milb-badge"),
      positions: text(td[1]).split(",").map((p) => p.trim()).filter(Boolean),
      ...(org ? { mlbOrg: org } : {}),
      owned: !!td[3]!.querySelector(".pdb-owned") || (!td[3]!.querySelector(".pdb-fa") && !!teamId),
      status: text(td[3]!.querySelector(".pdb-status")),
      ...(teamId ? { team: { id: teamId, name: text(teamLink) } } : {}),
      ...(owner ? { owner } : {}),
      ...(Number.isFinite(contract) && contract > 0 ? { contract } : {}),
      ...(Number.isFinite(thru) && thru > 0 ? { signedThru: thru } : {}),
    });
  }
  const total = Number(text(root.querySelector(".pagination-info")).match(/of\s+([\d,]+)\s+players/)?.[1]?.replace(/,/g, ""));
  return { rows, ...(Number.isFinite(total) ? { total } : {}) };
}

const key = (name: string) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

/**
 * A free agent in the league by his name: the search for his full name, then for his last name when that finds no one.
 * `found` only for exactly one free agent with that name (two namesakes: neither, `ambiguous`); `owned` when the only
 * player by that name is on a roster.
 */
export async function findBaseballFreeAgent(browser: FodsBrowser, input: { name: string; leagueId?: string }): Promise<{ found?: PlayerDatabaseRow; owned?: PlayerDatabaseRow; ambiguous?: boolean; searched: string[] }> {
  const want = key(input.name);
  const last = input.name.trim().split(/\s+/).slice(-1)[0] ?? input.name;
  const searched: string[] = [];
  for (const q of [input.name, last]) {
    const url = playerDatabaseUrl({ leagueId: input.leagueId, q, status: "" });
    searched.push(url);
    const page = await browser.get(url);
    if (isSignInPage(page)) throw new LoginRequiredError(page.finalUrl);
    if (page.status >= 400) throw new Error(`FODS answered HTTP ${page.status} for the player database`);
    const same = parsePlayerDatabase(page.html).rows.filter((r) => key(r.name) === want);
    if (!same.length) continue;
    const free = same.filter((r) => !r.owned);
    if (free.length === 1 && same.length === 1) return { found: free[0]!, searched };
    if (free.length > 1 || (free.length && same.length > 1)) return { ambiguous: true, searched };
    if (same.length === 1) return { owned: same[0]!, searched };
    return { ambiguous: true, searched };
  }
  return { searched };
}
