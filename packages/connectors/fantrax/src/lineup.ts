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
 */
import { type Ruleset, type SlotAssignment, validateLineup } from "@fa/rules";
import { FantraxApiError, type FantraxClient, LoginRequiredError, nothingSent } from "./api";
import { FantraxBrowserUnavailableError } from "./browser-transport";
import { type FantraxPlayer, type FantraxRoster, fetchRosterInfo, POSITION_CODES, rulesSlot, STATUS_IDS, toRulesRoster } from "./roster";

export interface SetLineupInput {
  ruleset: Ruleset;
  /** The wanted slots in Fantrax scorer ids and ruleset slots (G, F, C, FLX, BN, IR). Players not listed keep theirs. */
  lineup: SlotAssignment[];
  /** Refuse to act unless the roster read shows this lineup period (the planner's day). */
  period?: number;
  applyToFuturePeriods?: boolean;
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
  | { outcome: "confirmed"; posted: boolean; period: number; moves: LineupMove[]; verifiedAt: Date; after: SlotAssignment[]; preview?: string[] }
  | { outcome: "failed"; posted: boolean; period?: number; reason: string; detail?: unknown };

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

export async function setLineup(client: FantraxClient, input: SetLineupInput): Promise<SetLineupResult> {
  let before: FantraxRoster;
  try {
    const read = await fetchRosterInfo(client);
    input.onRead?.("before", read.data);
    before = read.roster;
  } catch (e) {
    // Nothing sent yet: a browser that cannot open or a login stop goes to the caller, which keeps the move approved.
    if (e instanceof FantraxBrowserUnavailableError || e instanceof LoginRequiredError) throw e;
    return { outcome: "failed", posted: false, reason: (e as Error).message };
  }
  if (input.period !== undefined && before.period !== input.period) {
    return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax shows lineup period ${before.period}, not the wanted ${input.period}` };
  }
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
  const errors = validateLineup(input.ruleset, players, wanted, { previous: current }).filter((v) => v.severity === "error");
  if (errors.length) return { outcome: "failed", posted: false, period: before.period, reason: "wanted lineup is not legal for the current roster", detail: errors };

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
    return { outcome: "failed", posted: false, period: before.period, reason: `preview failed: ${(e as Error).message}` };
  }
  const previewErrors = responseErrors(preview);
  if (previewErrors.length) return { outcome: "failed", posted: false, period: before.period, reason: `Fantrax refused the preview: ${previewErrors.join("; ")}`, detail: preview.fantasyResponse };
  const changes = preview.fantasyResponse?.lineupChanges ?? [];
  const previewIds = new Set(changes.map((c) => c.scorerId).filter(Boolean));
  const wantedIds = new Set(moves.map((m) => m.scorerId));
  const unexpected = [...previewIds].filter((id) => !wantedIds.has(id as string));
  const missing = [...wantedIds].filter((id) => !previewIds.has(id));
  if (unexpected.length || missing.length) {
    return { outcome: "failed", posted: false, period: before.period, reason: "Fantrax's preview lists different moves than wanted", detail: { preview: changes, unexpected, missing } };
  }
  const previewText = changes.map((c) => `${byId.get(c.scorerId ?? "")?.name ?? c.scorerId}: ${c.text}`);

  // 2. Execute.
  let exec: FantasyResponse;
  try {
    exec = await client.call<FantasyResponse>("confirmOrExecuteTeamRosterChanges", body);
  } catch (e) {
    // Thrown before the request left (audit BUG-017): the execute was never sent. After the 20 s budget the browser
    // transport reopens its connection right here, and a sign-in page or bot check on that reopen used to come back as
    // "posted". The two kinds the jobs handle go to them, like the read and the preview above (the move stays
    // approved; a sign-in stop raises the login exception); any other not-sent error is a failure with posted: false.
    if (e instanceof FantraxBrowserUnavailableError || (e instanceof LoginRequiredError && e.beforeSend)) throw e;
    if (nothingSent(e)) return { outcome: "failed", posted: false, period: before.period, reason: `execute not sent: ${(e as Error).message}` };
    // A sign-in answer to the execute itself still means the request left: reported as posted, never as "not sent".
    const detail = e instanceof FantraxApiError ? { code: e.code } : undefined;
    return { outcome: "failed", posted: true, period: before.period, reason: `execute failed: ${(e as Error).message}`, detail };
  }
  const execErrors = responseErrors(exec);
  if (execErrors.length) return { outcome: "failed", posted: true, period: before.period, reason: `Fantrax rejected the lineup: ${execErrors.join("; ")}`, detail: exec.fantasyResponse };

  // 3. Confirm only from the re-read.
  let after: FantraxRoster;
  try {
    const read = await fetchRosterInfo(client);
    input.onRead?.("after", read.data);
    after = read.roster;
  } catch (e) {
    return { outcome: "failed", posted: true, period: before.period, reason: `posted, but the re-read failed: ${(e as Error).message}` };
  }
  const afterBy = new Map(after.players.map((p) => [p.scorerId, rulesSlot(p)]));
  const notShown = moves.filter((m) => afterBy.get(m.scorerId) !== m.to);
  if (notShown.length) {
    return { outcome: "failed", posted: true, period: before.period, reason: "posted, but the re-read does not show every wanted slot", detail: notShown.map((m) => ({ ...m, shows: afterBy.get(m.scorerId) ?? "(gone)" })) };
  }
  return { outcome: "confirmed", posted: true, period: before.period, moves, verifiedAt: new Date(), after: toRulesRoster(after).lineup, preview: previewText };
}
