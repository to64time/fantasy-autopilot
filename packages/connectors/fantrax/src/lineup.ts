/**
 * Write part, lineups: set the Hawks' active six on Fantrax for the current lineup period and verify by re-reading.
 *
 * Fantrax's own flow (recorded from a change Kyle made on Oct 21 2026): `confirmOrExecuteTeamRosterChanges` with
 * `confirm: true` previews and returns `fantasyResponse.lineupChanges` (one line per move, "Reserve to Active",
 * "Flex to Guard"...); the same body without `confirm` executes. The body carries every rostered player in `fieldMap`
 * as `{ posId, stId }`, so an unchanged player is sent exactly as he is. `adminMode` is always false (Kyle is not the
 * commissioner); `applyToFuturePeriods` follows the page's default (true: the lineup carries forward until changed).
 *
 * The result says `confirmed` only when the re-read shows every wanted slot. A preview that lists different moves than
 * the wanted ones, an error reply, or a re-read that disagrees is `failed`; nothing is retried blindly.
 *
 * Guards before the execute (audit BUG-093, BUG-111, BUG-112), each acting only on what Fantrax actually said (a field
 * that is absent is no information and refuses nothing): the roster read must be Kyle's own team (`teamId` when the
 * caller gives it, and the answer's own `myTeamIds`); the preview's "Period <b>N" must be the roster's period; every
 * preview line must name its player. A busy answer (HTTP 429 / 5xx) or a dropped browser on the read or the preview is
 * a not-sent error thrown to the caller, which keeps the move approved (audit BUG-115).
 */
import { type Ruleset, type SlotAssignment, rosterCountOnly, validateLineup } from "@fa/rules";
import { FantraxApiError, type FantraxClient, FantraxTransportError, LoginRequiredError, nothingSent } from "./api";
import { FantraxBrowserUnavailableError } from "./browser-transport";
import { type FantraxPlayer, type FantraxRoster, fetchRosterInfo, POSITION_CODES, rulesSlot, STATUS_IDS, toRulesRoster } from "./roster";

export interface SetLineupInput {
  ruleset: Ruleset;
  /** The wanted slots in Fantrax scorer ids and ruleset slots (G, F, C, FLX, BN, IR). Players not listed keep theirs. */
  lineup: SlotAssignment[];
  /** Refuse to act unless the roster read shows this lineup period (the planner's day). */
  period?: number;
  /** Kyle's own Fantrax team id (the registry's `platformTeamId`): refuse to act on a roster read showing another team. */
  teamId?: string;
  applyToFuturePeriods?: boolean;
  /**
   * The planner did not believe Fantrax's lock marks (audit D-10: most rows looked locked before the day's first
   * tip-off), so neither does the save (audit BUG-038): no row counts as locked here, and Fantrax's own preview decides
   * whether it takes the moves. The caller refuses any move whose game has started (the executor's tip-off check);
   * a preview that refuses, or names a later period, still sends nothing.
   */
  ignoreLockMarks?: boolean;
  /** Called with the raw getTeamRosterInfo response of the read before the change and of the re-read after it (the archive). */
  onRead?: (phase: "before" | "after", data: unknown) => void;
}

export interface FieldEntry {
  posId: string;
  stId: string;
}

export interface LineupMove {
  scorerId: string;
  name: string;
  from: string;
  to: string;
}

export type SetLineupResult =
  | { outcome: "confirmed"; posted: boolean; period: number; moves: LineupMove[]; verifiedAt: Date; after: SlotAssignment[]; preview?: string[]; /** Fantrax's own illegal-roster messages on the execute, when it sent any (the re-read still showed every slot). */ warnings?: string[] }
  | {
      outcome: "failed";
      posted: boolean;
      period?: number;
      reason: string;
      detail?: unknown;
      /**
       * Sent, but the re-read shows every moved player where he was (audit X-07: the execute's answer was lost or
       * refused): nothing changed on Fantrax, so the caller need not hold anything; the next run reads and saves again.
       */
      unchanged?: boolean;
    };

/** A ruleset slot -> Fantrax { posId, stId } for this player. BN keeps his listed position; IR too. */
export function fieldFor(p: FantraxPlayer, slot: string): FieldEntry {
  if (slot === "BN") return { posId: p.status === "active" ? defaultPos(p) : p.posId, stId: STATUS_IDS.RESERVE };
  if (slot === "IR") return { posId: p.status === "active" ? defaultPos(p) : p.posId, stId: STATUS_IDS.IR };
  const posId = POSITION_CODES[slot];
  if (!posId) throw new Error(`"${slot}" is not a Fantrax slot`);
  return { posId, stId: STATUS_IDS.ACTIVE };
}

/** A benched starter's listed position: his first eligible non-flex position id. */
function defaultPos(p: FantraxPlayer): string {
  const nonFlex = p.eligiblePosIds.find((id) => id !== POSITION_CODES.FLX);
  return nonFlex ?? p.posId;
}

/** The full fieldMap: every player as he is, the wanted ones changed. */
export function buildFieldMap(roster: FantraxRoster, wanted: readonly SlotAssignment[]): Record<string, FieldEntry> {
  const byId = new Map(roster.players.map((p) => [p.scorerId, p]));
  const map: Record<string, FieldEntry> = {};
  for (const p of roster.players) map[p.scorerId] = { posId: p.posId, stId: p.statusId };
  for (const a of wanted) {
    const p = byId.get(a.playerId);
    if (!p) throw new Error(`player ${a.playerId} is not on the Fantrax roster`);
    map[p.scorerId] = fieldFor(p, a.slot);
  }
  return map;
}

interface FantasyResponse {
  fantasyResponse?: { msgType?: string; mainMsg?: string; lineupChanges?: Array<{ scorerId?: string; text?: string }>; errorMsg?: string; errorMsgs?: string[]; [k: string]: unknown };
  [k: string]: unknown;
}

function responseErrors(r: FantasyResponse): string[] {
  const fr = r.fantasyResponse ?? {};
  const out: string[] = [];
  if (fr.errorMsg) out.push(String(fr.errorMsg));
  if (Array.isArray(fr.errorMsgs)) out.push(...fr.errorMsgs.map(String));
  if (fr.msgType && /ERROR|FAIL/i.test(String(fr.msgType))) out.push(`msgType ${fr.msgType}: ${fr.mainMsg ?? ""}`);
  return out;
}

/** An answer that is not an object (`null`): no fantasyResponse to read, and not a throw after a write (needs-confirmation 2). */
const isAnswer = (r: unknown): r is FantasyResponse => typeof r === "object" && r !== null;

/**
 * Fantrax's words for where a preview line sends a player ("Reserve to Active", "Active to Reserve", "Flex to Guard":
 * the recording of Oct 21 2026; a move into FLX read "Reserve to Active"). "Active" is any starting slot.
 */
const PREVIEW_DESTINATIONS: Record<string, readonly string[]> = { active: ["G", "F", "C", "FLX"], reserve: ["BN"], guard: ["G"], forward: ["F"], center: ["C"], flex: ["FLX"] };

/** The slots a preview line's "<from> to <to>" allows; undefined for words not known here (no information, refuses nothing). */
export function previewDestination(text: unknown): readonly string[] | undefined {
  if (typeof text !== "string") return undefined;
  const to = /^\s*\S.*?\s+to\s+(.+?)\s*$/i.exec(text)?.[1];
  return to ? PREVIEW_DESTINATIONS[to.toLowerCase()] : undefined;
}

/** The lineup period a preview says the change takes effect in ("... in Period <b>2 (Oct 21, 2026)</b>"), when it says one. */
export function previewPeriod(mainMsg: unknown): number | undefined {
  if (typeof mainMsg !== "string") return undefined;
  const m = mainMsg.replace(/<[^>]*>/g, " ").match(/\bPeriod\s+(\d+)\b/i);
  return m ? Number(m[1]) : undefined;
}

/** What the execute's answer says it did (`textArray.model`), each field only when Fantrax sent it. */
function executeModel(exec: FantasyResponse): { period?: number; illegal: string[] } {
  const model = ((exec.textArray as { model?: Record<string, unknown> } | undefined)?.model ?? {}) as Record<string, unknown>;
  const info = (model.rosterAdjustmentInfo ?? {}) as Record<string, unknown>;
  const period = typeof info.rosterLimitPeriod === "number" ? info.rosterLimitPeriod : undefined;
  const msgs = Array.isArray(model.illegalRosterMsgs) ? model.illegalRosterMsgs.map((m) => (typeof m === "string" ? m : JSON.stringify(m))) : [];
  const n = typeof model.numIllegalRosterMsgs === "number" ? model.numIllegalRosterMsgs : 0;
  const first = typeof model.firstIllegalRosterPeriod === "number" && model.firstIllegalRosterPeriod > 0 ? ` (first illegal period ${model.firstIllegalRosterPeriod})` : "";
  const illegal = msgs.length ? msgs.map((m) => `${m}${first}`) : n > 0 ? [`Fantrax reported ${n} illegal-roster message(s)${first}`] : [];
  return { ...(period !== undefined ? { period } : {}), illegal };
}

/**
 * A read or a preview that did not go through for a passing reason: Fantrax busy (HTTP 429 / 5xx) or the browser
 * dropping mid-request. Neither changes anything on Fantrax, so it is a not-sent error for the caller, which keeps the
 * move approved for the next run instead of failing a lineup that was never sent (audit BUG-115).
 */
function passing(e: unknown, step: string): FantraxBrowserUnavailableError | undefined {
  if (e instanceof FantraxApiError && /^HTTP (429|5\d\d)$/.test(e.code)) return new FantraxBrowserUnavailableError(e.message, `Fantrax was busy on the ${step}`);
  if (e instanceof FantraxTransportError) return new FantraxBrowserUnavailableError(e.message, `the Browserless browser dropped on the ${step}`);
  return undefined;
}

export async function setLineup(client: FantraxClient, input: SetLineupInput): Promise<SetLineupResult> {
  let before: FantraxRoster;
  try {
    const read = await fetchRosterInfo(client);
    input.onRead?.("before", read.data);
    before = read.roster;
  } catch (e) {
    // Nothing sent yet: a browser that cannot open or a login stop goes to the caller, which keeps the move approved.
    if (e instanceof FantraxBrowserUnavailableError || e instanceof LoginRequiredError) throw e;
    const later = passing(e, "roster read");
    if (later) throw later;
    return { outcome: "failed", posted: false, reason: (e as Error).message };
  }
  // Own team only (audit BUG-112): the read sends no team id, so Fantrax answers with Kyle's team; anything else shown
  // (a session on another team, a changed default) is never written to.
  if (input.teamId && before.teamId !== input.teamId) {
    return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax shows team ${before.teamId}, not Kyle's team ${input.teamId}; nothing was sent` };
  }
  const own = before.myTeamIds ?? [];
  if (own.length && !own.includes(before.teamId)) {
    return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax shows team ${before.teamId}, which is not one of this sign-in's own teams (${own.join(", ")}); nothing was sent` };
  }
  if (input.period !== undefined && before.period !== input.period) {
    return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax shows lineup period ${before.period}, not the wanted ${input.period}` };
  }
  if (input.ignoreLockMarks) before = { ...before, players: before.players.map((p) => (p.locked ? { ...p, locked: false } : p)) };
  const byId = new Map(before.players.map((p) => [p.scorerId, p]));
  for (const a of input.lineup) {
    const p = byId.get(a.playerId);
    if (!p) return { outcome: "failed", posted: false, period: before.period, reason: `player ${a.playerId} is not on the roster Fantrax shows` };
    if (p.status === "minors") return { outcome: "failed", posted: false, period: before.period, reason: `${p.name} is in the G-League unit; a lineup change never moves him (an up/down move needs the commissioner)` };
    if (a.slot === "IR" && p.status !== "ir") return { outcome: "failed", posted: false, period: before.period, reason: `${p.name} to IR is a roster move, not a lineup change` };
    // The other direction too (audit BUG-016): a player benched when the plan was made and put on IR since would
    // otherwise go IR -> slot, an IR activation Kyle never approved (and a possible 15-man overflow).
    if (p.status === "ir" && a.slot !== "IR") return { outcome: "failed", posted: false, period: before.period, reason: `${p.name} is on IR on Fantrax; moving him to ${a.slot} is an IR activation, a roster move, not a lineup change` };
  }

  const { players, lineup: current } = toRulesRoster(before);
  const wantedBy = new Map(input.lineup.map((a) => [a.playerId, a.slot]));
  const wanted: SlotAssignment[] = current.map((a) => ({ slot: wantedBy.get(a.playerId) ?? a.slot, playerId: a.playerId }));
  // A roster count no lineup change can fix (audit O-03: one too many on the bench after a 2-for-1 trade) does not stop
  // the save of the others; Fantrax itself may still refuse it, at the preview, before anything is sent.
  const violations = validateLineup(input.ruleset, players, wanted, { previous: current });
  const errors = violations.filter((v) => v.severity === "error");
  if (errors.length && !rosterCountOnly(input.ruleset, wanted, violations)) return { outcome: "failed", posted: false, period: before.period, reason: "wanted lineup is not legal for the current roster", detail: errors };

  const moves: LineupMove[] = [];
  for (const a of input.lineup) {
    const p = byId.get(a.playerId)!;
    const from = rulesSlot(p)!;
    if (from !== a.slot) moves.push({ scorerId: p.scorerId, name: p.name, from, to: a.slot });
  }
  if (!moves.length) return { outcome: "confirmed", posted: false, period: before.period, moves: [], verifiedAt: new Date(), after: current };
  const locked = moves.filter((m) => byId.get(m.scorerId)!.locked);
  if (locked.length) return { outcome: "failed", posted: false, period: before.period, reason: "a wanted move touches a player Fantrax shows as locked", detail: locked };

  const fieldMap = buildFieldMap(before, input.lineup);
  const body = {
    rosterLimitPeriod: before.period,
    fantasyTeamId: before.teamId,
    daily: false,
    adminMode: false,
    applyToFuturePeriods: input.applyToFuturePeriods ?? before.applyToFuturePeriods ?? true,
    fieldMap,
  };

  // 1. Preview. Fantrax lists the moves it understood; they must cover exactly the players we meant to move.
  let preview: FantasyResponse;
  try {
    preview = await client.call<FantasyResponse>("confirmOrExecuteTeamRosterChanges", { ...body, confirm: true });
  } catch (e) {
    // A preview changes nothing on Fantrax, so these two still mean nothing was done.
    if (e instanceof FantraxBrowserUnavailableError || e instanceof LoginRequiredError) throw e;
    const later = passing(e, "preview");
    if (later) throw later;
    return { outcome: "failed", posted: false, period: before.period, reason: `preview failed: ${(e as Error).message}` };
  }
  if (!isAnswer(preview)) return { outcome: "failed", posted: false, period: before.period, reason: "preview failed: Fantrax's answer was empty; nothing was sent" };
  const previewErrors = responseErrors(preview);
  if (previewErrors.length) return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax refused the preview: ${previewErrors.join("; ")}`, detail: preview.fantasyResponse };
  // The period the preview names must be the roster's (audit BUG-093): after a lock or near midnight Eastern Fantrax
  // could apply the change to a later period. A preview that names none says nothing and is not refused.
  const takesEffect = previewPeriod(preview.fantasyResponse?.mainMsg);
  if (takesEffect !== undefined && takesEffect !== before.period) {
    return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax's preview says the change takes effect in period ${takesEffect}, not the roster's period ${before.period}; nothing was sent`, detail: { mainMsg: preview.fantasyResponse?.mainMsg } };
  }
  const changes = preview.fantasyResponse?.lineupChanges ?? [];
  // A line without a player id cannot be matched to a wanted move (audit BUG-111): it is a change nobody asked for.
  const idless = changes.filter((c) => !c.scorerId);
  if (idless.length) {
    return { outcome: "failed", posted: false, period: before.period, reason: "Fantrax's preview lists a change without a player id; nothing was sent", detail: { preview: changes, idless } };
  }
  const previewIds = new Set(changes.map((c) => c.scorerId).filter(Boolean));
  const wantedIds = new Set(moves.map((m) => m.scorerId));
  const unexpected = [...previewIds].filter((id) => !wantedIds.has(id as string));
  const missing = [...wantedIds].filter((id) => !previewIds.has(id));
  if (unexpected.length || missing.length) {
    return { outcome: "failed", posted: false, period: before.period, reason: "Fantrax's preview lists different moves than wanted", detail: { preview: changes, unexpected, missing } };
  }
  // The same players, but where to (needs-confirmation 2 of the Nov 24 audit): a line whose words name a destination that
  // is not the wanted slot means Fantrax read the fieldMap otherwise. Words not known here say nothing and refuse nothing.
  const wantedTo = new Map(moves.map((m) => [m.scorerId, m.to]));
  const elsewhere = changes.filter((c) => {
    const to = previewDestination(c.text);
    return to !== undefined && !to.includes(wantedTo.get(c.scorerId!)!);
  });
  if (elsewhere.length) {
    return { outcome: "failed", posted: false, period: before.period, reason: "Fantrax's preview moves a player somewhere other than wanted; nothing was sent", detail: { preview: changes, elsewhere: elsewhere.map((c) => ({ ...c, wanted: wantedTo.get(c.scorerId!) })) } };
  }
  const previewText = changes.map((c) => `${byId.get(c.scorerId ?? "")?.name ?? c.scorerId}: ${c.text}`);

  // The re-read is a harmless read: a passing failure (Fantrax busy, the browser dropping or failing to reopen) gets
  // one more try before the save is called unverified, which blocks every Hawks move until Kyle clears it (audit,
  // Dec 1 2026). The write itself is never sent again.
  const reread = async () => {
    const read = await fetchRosterInfo(client);
    input.onRead?.("after", read.data);
    return read.roster;
  };
  const readAfter = async (): Promise<FantraxRoster | { error: string }> => {
    try {
      return await reread();
    } catch (first) {
      if (!(first instanceof FantraxBrowserUnavailableError) && !passing(first, "re-read")) return { error: `the re-read failed: ${(first as Error).message}` };
      try {
        return await reread();
      } catch (e) {
        return { error: `the re-read failed twice: ${(e as Error).message}` };
      }
    }
  };
  /**
   * A save whose answer was lost, that Fantrax refused, or that named another period (audit X-07) is settled by the same
   * re-read instead of being left unverified: every wanted slot shown is confirmed; every moved player where he was is
   * a failure that changed nothing (`unchanged`, no hold); anything else, or a re-read that fails too, stays unverified.
   */
  const settle = async (why: string, detail?: unknown): Promise<SetLineupResult> => {
    const after = await readAfter();
    if ("error" in after) return { outcome: "failed", posted: true, period: before.period, reason: `${why}; ${after.error}`, detail };
    if (after.teamId !== before.teamId || after.period !== before.period) {
      return { outcome: "failed", posted: true, period: before.period, reason: `${why}; the re-read shows team ${after.teamId} period ${after.period}, not team ${before.teamId} period ${before.period}: nothing is confirmed`, detail };
    }
    const afterBy = new Map(after.players.map((p) => [p.scorerId, rulesSlot(p)]));
    if (moves.every((m) => afterBy.get(m.scorerId) === m.to)) {
      return { outcome: "confirmed", posted: true, period: before.period, moves, verifiedAt: new Date(), after: toRulesRoster(after).lineup, preview: previewText, warnings: [`${why}, but the re-read shows every wanted slot`] };
    }
    if (moves.every((m) => afterBy.get(m.scorerId) === m.from)) {
      return { outcome: "failed", posted: true, unchanged: true, period: before.period, reason: `${why}; the re-read shows the lineup as it was: nothing changed on Fantrax`, detail };
    }
    return { outcome: "failed", posted: true, period: before.period, reason: `${why}; the re-read shows only part of it`, detail: moves.map((m) => ({ ...m, shows: afterBy.get(m.scorerId) ?? "(gone)" })) };
  };

  // 2. Execute.
  let exec: FantasyResponse;
  try {
    // An empty (null) answer says nothing about what was done: the re-read decides, as for any answer.
    const answer = await client.call<FantasyResponse | null>("confirmOrExecuteTeamRosterChanges", body);
    exec = isAnswer(answer) ? answer : {};
  } catch (e) {
    // Thrown before the request left (audit BUG-017): the execute was never sent. After the 20 s budget the browser
    // transport reopens its connection right here, and a sign-in page or bot check on that reopen used to come back as
    // "posted". The two kinds the jobs handle go to them, like the read and the preview above (the move stays
    // approved; a sign-in stop raises the login exception); any other not-sent error is a failure with posted: false.
    if (e instanceof FantraxBrowserUnavailableError || (e instanceof LoginRequiredError && e.beforeSend)) throw e;
    if (nothingSent(e)) return { outcome: "failed", posted: false, period: before.period, reason: `execute not sent: ${(e as Error).message}` };
    // A sign-in answer to the execute itself still means the request left: reported as posted, never as "not sent",
    // and settled by the re-read (audit X-07: the answer lost, Fantrax may have the lineup).
    const detail = e instanceof FantraxApiError ? { code: e.code } : undefined;
    return settle(`execute failed: ${(e as Error).message}`, detail);
  }
  const execErrors = responseErrors(exec);
  if (execErrors.length) return settle(`Fantrax rejected the lineup: ${execErrors.join("; ")}`, exec.fantasyResponse);
  // What the execute says it did (audit BUG-093). Another period is a miss for this period, settled by the re-read;
  // illegal-roster messages are left to the re-read (a save Fantrax shows in place is confirmed, with them as warnings).
  const did = executeModel(exec);
  if (did.period !== undefined && did.period !== before.period) {
    return settle(`Fantrax applied the change to period ${did.period}, not period ${before.period}`, { rosterLimitPeriod: did.period, illegal: did.illegal });
  }

  // 3. Confirm only from the re-read.
  const read = await readAfter();
  if ("error" in read) return { outcome: "failed", posted: true, period: before.period, reason: `posted, but ${read.error}` };
  const after = read;
  // The re-read must be of the same team and period as the read the change was built on, or it confirms nothing.
  if (after.teamId !== before.teamId || after.period !== before.period) {
    return { outcome: "failed", posted: true, period: before.period, reason: `posted, but the re-read shows team ${after.teamId} period ${after.period}, not team ${before.teamId} period ${before.period}: nothing is confirmed` };
  }
  const afterBy = new Map(after.players.map((p) => [p.scorerId, rulesSlot(p)]));
  const notShown = moves.filter((m) => afterBy.get(m.scorerId) !== m.to);
  if (notShown.length) {
    return { outcome: "failed", posted: true, period: before.period, reason: `posted, but the re-read does not show every wanted slot${did.illegal.length ? ` (Fantrax: ${did.illegal.join("; ")})` : ""}`, detail: notShown.map((m) => ({ ...m, shows: afterBy.get(m.scorerId) ?? "(gone)" })) };
  }
  return { outcome: "confirmed", posted: true, period: before.period, moves, verifiedAt: new Date(), after: toRulesRoster(after).lineup, preview: previewText, ...(did.illegal.length ? { warnings: did.illegal } : {}) };
}
