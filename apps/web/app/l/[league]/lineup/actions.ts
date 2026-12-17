// Not a "use server" module (audit, Dec 1 2026): every form posts to /api/act/<name>, which checks the session and the
// origin before it calls these. As server actions they were also reachable by a POST to the public /login path with
// an action id, with no session check of their own. Sign-in's own action is the only server action (app/login).
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { type LeagueSettings, leagues } from "@fa/db";
import { requireRuleset } from "@fa/rules";
import { latestSnapshot, leagueOr404 } from "@/lib/data";
import { db } from "@/lib/db";
import { withFlash } from "@/lib/flash";
import { ownPickup, setOwnLineup } from "@/lib/own-moves";
import { LINEUP_CHOICES_PARAM, type OwnMovesPlan, lineupChoicesParam, parseLineupForm, rosterFromPlan } from "@/lib/own-moves-form";

type RosterImport = { rosters: Record<string, Array<{ id: string }>> };

function back(league: string, tone: "good" | "bad", text: string): never {
  redirect(withFlash(`/l/${league}/lineup`, tone, text));
}

/** The latest plan, read again on the server: the form never supplies the roster, the slots' rules or the locks. */
async function latestPlan(league: string) {
  const l = await leagueOr404(league);
  if (l.sport !== "nfl") back(l.id, "bad", "Lineups are set here for NFL leagues only; the Hawks stay automatic.");
  const plan = (await latestSnapshot<OwnMovesPlan>(l.id, "plan"))?.payload;
  if (!plan?.previousLineup?.length) back(l.id, "bad", "No plan with a roster read yet; nothing was saved.");
  return { l, plan };
}

/** "Save my lineup": checked by the rules, then sent (or put on the to-do while lineups are off the ladder). */
export async function saveOwnLineup(formData: FormData): Promise<void> {
  const { l, plan } = await latestPlan(String(formData.get("league") ?? ""));
  const roster = rosterFromPlan(plan);
  // A save that is refused goes back to the editor with Kyle's choices still in it (audit U-06): they came back reset
  // to the plan's best, at the top of the page. The choices ride in the address and are checked again on the next save.
  const refused = (text: string): never => {
    const choices = lineupChoicesParam(formData, roster);
    redirect(`${withFlash(`/l/${l.id}/lineup`, "bad", text)}${choices ? `&${new URLSearchParams({ [LINEUP_CHOICES_PARAM]: choices }).toString()}` : ""}#own-lineup`);
  };
  if (String(formData.get("period") ?? "") !== plan.periodKey) refused("A newer plan arrived while you edited; check the lineup and save again.");
  if (!plan.ruleset) back(l.id, "bad", "This plan predates the lineup editor (it carries no rules to check against); the next plan run fixes it.");
  const lineup = parseLineupForm(formData, roster, plan.previousLineup);
  const r = await setOwnLineup(db(), { leagueId: l.id, periodKey: plan.periodKey, ruleset: requireRuleset(plan.ruleset), roster, previous: plan.previousLineup, lineup, nameOf: (id) => plan.forecasts[id]?.name ?? id });
  if (!r.ok) refused(r.text);
  back(l.id, "good", r.text);
}

/** "Add / drop": a free agent from the plan's list, a player of mine, or both. */
export async function pickUpPlayer(formData: FormData): Promise<void> {
  const { l, plan } = await latestPlan(String(formData.get("league") ?? ""));
  const addId = String(formData.get("add") ?? "");
  const dropId = String(formData.get("drop") ?? "");
  const fa = addId ? plan.freeAgents?.find((f) => f.id === addId) : undefined;
  if (addId && !fa) back(l.id, "bad", "That player is not in the latest plan's free agents; nothing was queued.");
  const [row] = await db().select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, l.id));
  const settings = (row?.settings ?? {}) as LeagueSettings;
  const imp = (await latestSnapshot<RosterImport>(l.id, "roster-import"))?.payload;
  const rostered = new Set(Object.values(imp?.rosters ?? {}).flat().map((p) => p.id));
  const r = await ownPickup(db(), {
    leagueId: l.id,
    periodKey: plan.periodKey,
    add: fa ? { id: fa.id, name: fa.name, position: fa.position } : undefined,
    drop: dropId ? { id: dropId, name: plan.forecasts[dropId]?.name ?? dropId } : undefined,
    myRosterIds: new Set(plan.previousLineup.map((a) => a.playerId)),
    rosteredIds: rostered,
    protectedIds: settings.protectedPlayerIds ?? [],
    valuable: new Map((plan.valuable ?? []).map((v) => [v.id, `${v.name}: ${v.reason}`])),
  });
  back(l.id, r.ok ? "good" : "bad", r.text);
}
