/**
 * The Hawks' free agents on the League tab (Kyle, Oct 28 2026; docs/FREE-AGENTS.md): the nightly `hawks-free-agents`
 * snapshot's two lists, and the thumbs-up: Operations drafts the agent offer or the G-League bid for WordPress and puts
 * "post it" on the to-do (a by-hand `contract` row, Done / Skip). Nothing is signed from here.
 */
import { SITE_ACTOR } from "@fa/core";
import { type Db, actions, recordIntent } from "@fa/db";
import { type FaRoute, type FreeAgentLists, type FreeAgentPick, draftSigningPost } from "@fa/planner/nba-free-agents";
import { and, eq, inArray } from "drizzle-orm";
import { alreadyDraftedText, redraftAfter, redraftNote } from "./drafts";

export interface HawksFreeAgentsSnapshot {
  date: string;
  generatedAt: string;
  source: "fantrax" | "espn";
  sourceNote: string;
  myName: string;
  competeSeason: number;
  starterLine?: number;
  /** The starter line came from a partial league map: `read` of `of` teams' values. */
  starterLinePartial?: { read: number; of: number };
  lists: FreeAgentLists;
}

/** The stash heading's starter line, and when the league map behind it was partial, how many teams it had. */
export function starterLineText(snap: Pick<HawksFreeAgentsSnapshot, "starterLine" | "starterLinePartial">): string {
  if (snap.starterLine === undefined) return "";
  const partial = snap.starterLinePartial ? `, from a partial league map: ${snap.starterLinePartial.read} of ${snap.starterLinePartial.of} teams read` : "";
  return ` (the starter line: ${Math.round(snap.starterLine).toLocaleString("en-US")}${partial})`;
}

export const ROUTE_LABEL: Record<FaRoute, string> = { "two-way": "Two-way", "g-league": "G-League claim", standard: "Standard contract" };

/** The routes a thumbs-up may draft: every one the CBA leaves open or to check, best first. */
export function draftableRoutes(p: FreeAgentPick): FaRoute[] {
  const open = p.routes.filter((r) => r.open !== "no").map((r) => r.route);
  return p.best ? [p.best, ...open.filter((r) => r !== p.best)] : open;
}

/** The free agents already liked (an open `contract` row drafted for him). */
export async function likedFreeAgents(db: Db, leagueId: string): Promise<Set<string>> {
  const rows = await db
    .select({ payload: actions.payload })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "contract"), inArray(actions.status, ["proposed", "alerted", "reported_done", "confirmed"])));
  return new Set(rows.map((r) => (r.payload as { freeAgent?: string } | null)?.freeAgent).filter((x): x is string => !!x));
}

/**
 * 👍: the drafted post for the route Kyle picked, and "post it" on his to-do (by hand: Done / Skip). The same player
 * and route on the same day is one row.
 */
export async function likeFreeAgent(db: Db, input: { leagueId: string; pick: FreeAgentPick; route: FaRoute; myName: string; season: number; date: string }): Promise<{ ok: boolean; text: string; actionId?: string }> {
  const { pick, route } = input;
  if (!draftableRoutes(pick).includes(route)) return { ok: false, text: `${ROUTE_LABEL[route]} is not open for ${pick.name}; nothing was drafted.` };
  const draft = draftSigningPost(pick, input.myName, route);
  const summary = `${route === "g-league" ? "Bid on" : "Sign"} ${pick.name} (${ROUTE_LABEL[route].toLowerCase()}): post it on WordPress`;
  const recorded = await recordIntent(db, {
    leagueId: input.leagueId,
    period: { season: input.season, date: input.date },
    type: "contract",
    payload: { freeAgent: pick.id, route },
    actor: SITE_ACTOR,
    reopenTerminal: redraftAfter,
    // One transaction with the insert; a row found still `proposed` takes the step now (audit B-31).
    firstStep: { to: "alerted", actor: SITE_ACTOR, note: "Operations drafted the post; Kyle makes the signing himself" },
    note: "liked on the League tab (free agents)",
    explanation: { summary, draft, todo: route === "g-league" ? "Post the bid on WordPress (24 hours), then tap Done." : "Agree it with his agent, post it on WordPress, then tap Done.", freeAgent: { name: pick.name, route, nowGain: pick.nowGain, competeValue: pick.competeValue } },
  });
  if (!recorded.placed) return { ok: true, text: alreadyDraftedText(recorded.action.status), actionId: recorded.action.id };
  return { ok: true, text: `${summary}: the draft is on your to-do and on the League tab.${await redraftNote(db, recorded)}`, actionId: recorded.action.id };
}

/** The drafted signing posts waiting for Kyle (open by-hand rows), for the League tab's drafted posts. */
export async function signingDrafts(db: Db, leagueId: string) {
  const rows = await db
    .select({ id: actions.id, status: actions.status, payload: actions.payload, explanation: actions.explanation, createdAt: actions.createdAt })
    .from(actions)
    .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "contract"), eq(actions.status, "alerted")));
  return rows.filter((r) => (r.payload as { freeAgent?: string } | null)?.freeAgent && (r.explanation as { draft?: string } | null)?.draft);
}
