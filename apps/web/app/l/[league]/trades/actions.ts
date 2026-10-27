"use server";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { TradeIdea, TradePlayer } from "@fa/decisions";
import { type LeagueSettings, leagues } from "@fa/db";
import { latestSnapshot, leagueOr404, teamName } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";
import { type PendingOfferView, answerOffer, dislikeIdea, filterQuery, likeIdea, parseIdeaFilters, sameTrade } from "@/lib/trade-center";

type IdeasSnap = { periodKey: string; myTeam: number; ideas: TradeIdea[]; teams: Record<string, TradePlayer[]>; protectedPlayerIds: string[] };
type PlanSnap = { periodKey: string; tradeOffers?: Array<{ offer: PendingOfferView }> };

const field = (f: FormData, k: string) => String(f.get(k) ?? "");
const ids = (f: FormData, k: string) => field(f, k).split(",").map((s) => s.trim()).filter(Boolean);

/** Back to the Trades page with the filters kept and the answer as a flash. */
function back(league: string, f: FormData, tone: "good" | "bad", text: string): never {
  const filters = filterQuery(parseIdeaFilters({ fteam: field(f, "fteam"), fpos: field(f, "fpos"), fshape: field(f, "fshape"), fgain: field(f, "fgain") }));
  revalidatePath("/", "layout");
  redirect(withFlash(`/l/${league}/trades`, tone, text) + (filters ? `&${filters}` : ""));
}

async function context(league: string) {
  const l = await leagueOr404(league);
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
  return { l, settings: (row?.settings ?? {}) as LeagueSettings };
}

/** The idea the button names, found again in the week's snapshot (the form is never trusted for the players). */
async function findIdea(league: string, f: FormData) {
  const snap = (await latestSnapshot<IdeasSnap>(league, "trade-ideas"))?.payload;
  const trade = { team: Number(field(f, "team")), give: ids(f, "give"), get: ids(f, "get") };
  if (!snap || snap.periodKey !== field(f, "period")) return undefined;
  const idea = snap.ideas.find((i) => sameTrade({ team: i.team, give: i.offer.give, get: i.offer.get }, trade));
  if (!idea) return undefined;
  const names = new Map<string, string>();
  for (const ps of Object.values(snap.teams)) for (const p of ps) names.set(p.id, p.name);
  return { snap, idea, nameOf: (id: string) => names.get(id) };
}

/** 👍: the proposal on the ledger (by hand or for Approve) and a pending note. */
export async function likeTradeIdea(formData: FormData): Promise<void> {
  const league = field(formData, "league");
  const { l, settings } = await context(league);
  const found = await findIdea(l.id, formData);
  if (!found) back(l.id, formData, "bad", "That idea is no longer in this week's list; nothing was queued.");
  const r = await likeIdea(db(), { leagueId: l.id, periodKey: found.snap.periodKey, idea: found.idea, teamName: teamName(l, found.idea.team), protectedIds: settings.protectedPlayerIds ?? found.snap.protectedPlayerIds, nameOf: found.nameOf });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}

/** 👎: a declined note, so it is never suggested again. */
export async function dislikeTradeIdea(formData: FormData): Promise<void> {
  const league = field(formData, "league");
  const { l } = await context(league);
  const found = await findIdea(l.id, formData);
  if (!found) back(l.id, formData, "bad", "That idea is no longer in this week's list.");
  const r = await dislikeIdea(db(), { leagueId: l.id, idea: found.idea, teamName: teamName(l, found.idea.team), nameOf: found.nameOf });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}

/** Accept / Reject an offer pending on Yahoo at the latest plan. */
export async function answerTradeOffer(formData: FormData): Promise<void> {
  const league = field(formData, "league");
  const { l, settings } = await context(league);
  const decision = field(formData, "decision");
  if (decision !== "accept" && decision !== "reject") back(l.id, formData, "bad", "That button did not say accept or reject.");
  const plan = (await latestSnapshot<PlanSnap>(l.id, "plan"))?.payload;
  const offer = plan?.tradeOffers?.find((o) => o.offer.id === field(formData, "offer"))?.offer;
  if (!plan || !offer) back(l.id, formData, "bad", "That offer is no longer in the latest plan; answer it on Yahoo.");
  const r = await answerOffer(db(), { leagueId: l.id, periodKey: plan.periodKey, offer, decision, teamName: offer.otherTeamName ?? teamName(l, offer.otherTeam), protectedIds: settings.protectedPlayerIds ?? [] });
  back(l.id, formData, r.ok ? "good" : "bad", r.text);
}
