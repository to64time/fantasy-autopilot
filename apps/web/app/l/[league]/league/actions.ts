"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";
import { type HawksLeagueSnapshot, dislikeLeagueIdea, leagueFilterQuery, likeLeagueIdea, parseLeagueFilters, sameLeagueTrade } from "@/lib/hawks-league";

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
  const r = await likeLeagueIdea(db(), { leagueId: l.id, idea: found.idea, myName, season: found.snap.currentSeason ?? nbaSeasonOf(found.snap.date), date: found.snap.date });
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
