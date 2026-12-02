// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";
import type { FaRoute } from "@fa/planner/nba-free-agents";
import { type HawksFreeAgentsSnapshot, likeFreeAgent } from "@/lib/free-agents";
import { type HawksLeagueSnapshot, dislikeLeagueIdea, leagueFilterQuery, likeLeagueIdea, parseLeagueFilters, sameLeagueTrade } from "@/lib/hawks-league";
import { type LeagueTalk, likeTalkPost } from "@/lib/league-talk";

const field = (f: FormData, k: string) => String(f.get(k) ?? "");
const ids = (f: FormData, k: string) => field(f, k).split(",").map((s) => s.trim()).filter(Boolean);
/** The NBA season a day belongs to (2027 = 2026-27: July on counts toward the next spring). */
const nbaSeasonOf = (day: string) => Number(day.slice(0, 4)) + (Number(day.slice(5, 7)) >= 7 ? 1 : 0);

function back(league: string, f: FormData, tone: "good" | "bad", text: string): never {
  const filters = leagueFilterQuery(parseLeagueFilters({ fteam: field(f, "fteam"), ftimeline: field(f, "ftimeline"), fshape: field(f, "fshape"), fgive: field(f, "fgive") }));
  revalidatePath("/", "layout");
  redirect(withFlash(`/l/${league}/league`, tone, text) + (filters ? `&${filters}` : ""));
}

/** The idea the button names, found again in the latest map (the form is never trusted for the players). */
async function findIdea(league: string, f: FormData) {
  const snap = await latestSnapshot<HawksLeagueSnapshot>(league, "hawks-league");
  if (!snap || snap.payload.date !== field(f, "date")) return undefined;
  const idea = snap.payload.ideas.find((i) => sameLeagueTrade({ teamId: i.teamId, give: i.give, get: i.get }, { teamId: field(f, "teamId"), give: ids(f, "give"), get: ids(f, "get") }));
  return idea ? { snap: snap.payload, idea } : undefined;
}

/** 👍: Operations drafts the WordPress post; "post it" goes on the to-do (by hand). */
export async function likeLeagueTradeIdea(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const found = await findIdea(l.id, formData);
  if (!found) back(l.id, formData, "bad", "That idea is no longer in tonight's list; nothing was drafted.");
  const myName = found.snap.values[found.snap.myTeamId]?.teamName ?? l.name;
  const r = await likeLeagueIdea(db(), { leagueId: l.id, idea: found.idea, myName, season: found.snap.currentSeason || nbaSeasonOf(found.snap.date), date: found.snap.date });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}

/** 👎: a declined note, so it is never suggested again. */
export async function dislikeLeagueTradeIdea(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const found = await findIdea(l.id, formData);
  if (!found) back(l.id, formData, "bad", "That idea is no longer in tonight's list.");
  const r = await dislikeLeagueIdea(db(), { leagueId: l.id, idea: found.idea });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}

/** 👍 on a free agent: Operations drafts the post for the route picked; "post it" goes on the to-do (by hand). */
export async function likeFreeAgentAction(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const snap = await latestSnapshot<HawksFreeAgentsSnapshot>(l.id, "hawks-free-agents");
  // Found again in the latest lists, never taken from the form.
  const pick = snap && snap.payload.date === field(formData, "date") ? [...snap.payload.lists.helpNow, ...snap.payload.lists.stash].find((p) => p.id === field(formData, "player")) : undefined;
  const route = field(formData, "route") as FaRoute;
  if (!snap || !pick || !(["two-way", "g-league", "standard"] as const).includes(route as never)) back(l.id, formData, "bad", "That free agent is no longer in tonight's lists; nothing was drafted.");
  const r = await likeFreeAgent(db(), { leagueId: l.id, pick, route, myName: snap.payload.myName, season: nbaSeasonOf(snap.payload.date), date: snap.payload.date });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}

/**
 * 👍 on a Slack post: Operations drafts the Slack reply for the idea named (found again in tonight's list) and the
 * WordPress post; "send it" goes on the to-do (by hand). The post is found again in the latest talk, never taken from
 * the form.
 */
export async function likeTalkPostAction(formData: FormData): Promise<void> {
  const l = await leagueOr404(field(formData, "league"));
  const snap = await latestSnapshot<HawksLeagueSnapshot>(l.id, "hawks-league");
  const talk = await latestSnapshot<LeagueTalk>(l.id, "hawks-league-talk");
  const post = talk?.payload.posts.find((p) => p.id === field(formData, "post"));
  const idea = snap?.payload.ideas.find((i) => sameLeagueTrade({ teamId: i.teamId, give: i.give, get: i.get }, { teamId: field(formData, "teamId"), give: ids(formData, "give"), get: ids(formData, "get") }));
  if (!snap || !post || !idea) back(l.id, formData, "bad", "That post or idea is no longer in tonight's lists; nothing was drafted.");
  const myName = snap.payload.values[snap.payload.myTeamId]?.teamName ?? l.name;
  const r = await likeTalkPost(db(), { leagueId: l.id, post, idea, myName, season: snap.payload.currentSeason || nbaSeasonOf(snap.payload.date), date: snap.payload.date });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}
