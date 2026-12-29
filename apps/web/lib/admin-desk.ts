/**
 * The league admin desk on the site (Kyle, Dec 8 2026: "start building the league admin desk"; docs/ADMIN-DESK.md):
 * the board for the Admin tab (the desk file deployed with the site, the Possible rulings the hourly Slack read stored,
 * Kyle's Confirm / Not a ruling, the fee rows, the calendar, the DPE lines) and "Ask Memphis", which drafts the DM.
 *
 * Ask Memphis goes by the autopilot's `commish_question` tier: `kyle` (as shipped) puts the DM on Kyle's to-do for him
 * to send (a by-hand row, Done / Skip); `approve` (only on his word) makes a row waiting for his Approve, which the
 * executor sends from his Slack as him (apps/worker lib/pitch-send.ts). Nothing is sent from here.
 */
import deskFile from "../../../leagues/hawks/admin-desk.json" with { type: "json" };
import calendarFile from "../../../leagues/hawks/calendar.json" with { type: "json" };
import policyFile from "../../../leagues/autopilot.json" with { type: "json" };
import { SITE_ACTOR } from "@fa/core";
import { type Db, type DeskDecisionRecord, type FirstStep, actions, leagues, recordIntent, snapshots } from "@fa/db";
import { type AdminDesk, type DeskApplication, type DeskBoard, type DeskFee, type RulingCandidate, askMemphisText, commissionerRoute, deskBoard, parseAdminDesk } from "@fa/planner/nba-admin-desk";
import { parseHawksCalendar } from "@fa/planner/nba-calendar";
import type { TalkPost } from "@fa/planner/nba-league-talk";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { finishDraft, liveDraft } from "./drafts";

export const DESK_CANDIDATES_KIND = "admin-desk-candidates";
const OPEN_ROWS = ["proposed", "awaiting_approval", "alerted", "submitted"] as const;

let parsed: AdminDesk | undefined;
/** The desk as deployed with the site (leagues/hawks/admin-desk.json), once. */
export function deployedDesk(): AdminDesk {
  parsed ??= parseAdminDesk(deskFile);
  return parsed;
}

/** The `commish_question` tier in the deployed policy: "kyle" unless Kyle moved it. */
export function askTier(): string {
  const tiers = (policyFile as { leagues: Record<string, { tiers: Record<string, string> }> }).leagues.hawks?.tiers ?? {};
  return tiers.commish_question ?? "shadow";
}

export interface AdminView {
  board: DeskBoard;
  /** Ask Memphis rows still open, newest first. */
  drafts: Array<{ id: string; status: string; text: string; createdAt: Date }>;
  candidatesAt?: Date;
}

/** Everything the Admin tab shows, read in one go. */
export async function adminView(db: Db, leagueId: string, today: string): Promise<AdminView> {
  const desk = deployedDesk();
  // The four reads are independent: together, not one after another (audit P-08).
  const [[snap], [league], feeRows, draftRows] = await Promise.all([
    db.select({ payload: snapshots.payload, fetchedAt: snapshots.fetchedAt }).from(snapshots).where(and(eq(snapshots.leagueId, leagueId), eq(snapshots.kind, DESK_CANDIDATES_KIND))).orderBy(desc(snapshots.fetchedAt)).limit(1),
    db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId)),
    db
      .select({ id: actions.id, status: actions.status, explanation: actions.explanation, createdAt: actions.createdAt })
      .from(actions)
      .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "contract"), inArray(actions.status, [...OPEN_ROWS]), sql`${actions.payload} ? 'fee'`))
      .orderBy(desc(actions.createdAt)),
    db
      .select({ id: actions.id, status: actions.status, payload: actions.payload, createdAt: actions.createdAt })
      .from(actions)
      .where(and(eq(actions.leagueId, leagueId), eq(actions.type, "league_message"), inArray(actions.status, [...OPEN_ROWS])))
      .orderBy(desc(actions.createdAt)),
  ]);
  const decisions: DeskDecisionRecord[] = league?.settings?.deskDecisions ?? [];
  const fees: DeskFee[] = feeRows.map((r) => {
    const ex = (r.explanation ?? {}) as { summary?: string; fee?: { deadline?: string } };
    return { id: r.id, summary: ex.summary ?? "League fee", status: r.status, ...(ex.fee?.deadline ? { due: ex.fee.deadline } : {}), at: r.createdAt.toISOString() };
  });
  const applications: DeskApplication[] = (league?.settings?.dpes ?? [])
    .filter((d) => d.status !== "used" && !(d.until && today > d.until))
    .map((d) => ({ what: `Disabled Player Exception for ${d.player}`, status: d.status === "approved" ? "approved by Memphis" : "not sent (apply on the Cap tab)", ...(d.amount !== undefined ? { amount: d.amount } : {}), ...(d.until ? { until: d.until } : {}) }));
  const board = deskBoard({
    desk,
    today,
    calendar: parseHawksCalendar(calendarFile),
    candidates: (snap?.payload as { candidates?: RulingCandidate[] } | undefined)?.candidates ?? [],
    decisions,
    fees,
    applications,
  });
  return {
    board,
    drafts: draftRows.map((r) => ({ id: r.id, status: r.status, text: String((r.payload as { text?: string }).text ?? ""), createdAt: r.createdAt })),
    ...(snap ? { candidatesAt: snap.fetchedAt } : {}),
  };
}

/**
 * Ask Memphis: the ticked open questions as one short DM. On the `kyle` tier it goes on the to-do for Kyle to send
 * (Done / Skip); on `approve` it waits for his Approve and needs his DM with the commissioner (from the league talk).
 * The same DM the same day is one row.
 */
export async function askMemphis(db: Db, input: { leagueId: string; ids: readonly string[]; date: string; season: number; posts?: ReadonlyArray<Pick<TalkPost, "channel" | "withTeamName" | "withUserId" | "at">>; teams?: Parameters<typeof commissionerRoute>[2] }): Promise<{ ok: boolean; text: string; actionId?: string }> {
  const desk = deployedDesk();
  const message = askMemphisText(desk, input.ids);
  if (!message) return { ok: false, text: "Tick at least one open question first." };
  const ask = [...new Set(input.ids)].filter((id) => desk.questions.some((q) => q.id === id && (q.status === "open" || q.status === "asked"))).sort();
  const tier = askTier();
  const sends = tier === "approve";
  // Never a deactivated member's DM; the push names the person (audit BUG-054).
  const route = sends ? commissionerRoute(input.posts ?? [], desk, input.teams ?? []) : undefined;
  const to = route?.to;
  if (sends && !to) return { ok: false, text: "No DM with the commissioner in the league talk yet, so there is nowhere to send it. Send it yourself in Slack." };
  const payload = { channel: "slack-dm", ...(to ? { to } : {}), ...(route?.toUser ? { toUser: route.toUser } : {}), ...(route?.toName ? { toName: route.toName } : {}), teamId: "commissioner", team: desk.commissioner.team, text: message, ideaKey: `ask:${ask.join(",")}`, give: [] as string[], get: [] as string[], ask };
  const live = await liveDraft(db, input.leagueId, "league_message", payload, input.date);
  // The row and its step to the to-do are one transaction; a row found still `proposed` takes the step now (B-31).
  const step: FirstStep = sends
    ? { to: "awaiting_approval", actor: SITE_ACTOR, note: "Ask Memphis: Approve sends it as Kyle" }
    : { to: "alerted", actor: SITE_ACTOR, note: "Ask Memphis: drafted; Kyle sends it himself" };
  const drafted = sends ? "Drafted. Approve it on your to-do to send it from your Slack." : "Drafted on your to-do. Send it to Memphis in Slack yourself, then tap Done.";
  if (live) {
    const f = await finishDraft(db, live, step);
    return { ok: true, text: f.placed ? drafted : f.status === "reported_done" || f.status === "confirmed" ? "Already sent." : "Already on your to-do.", actionId: live.id };
  }
  const rec = await recordIntent(db, {
    leagueId: input.leagueId,
    period: { season: input.season, date: input.date },
    type: "league_message",
    payload,
    actor: SITE_ACTOR,
    firstStep: step,
    note: "Ask Memphis on the Admin tab",
    ...(sends ? { approvalExpiresAt: new Date(Date.now() + 24 * 3_600_000) } : {}),
    explanation: sends
      ? { summary: `Questions to the commissioner (${ask.length})`, message, text: "Approve sends this from your Slack, as you, to the commissioner." }
      : { summary: `Send the commissioner ${ask.length === 1 ? "a rules question" : `${ask.length} rules questions`}`, message, todo: `Send this DM to Memphis yourself, then tap Done:\n\n${message}` },
  });
  if (!rec.placed) return { ok: true, text: "Already on your to-do.", actionId: rec.action.id };
  return { ok: true, text: drafted, actionId: rec.action.id };
}
