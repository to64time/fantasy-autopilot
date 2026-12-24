/**
 * The to-do list: what waits on Kyle across every league (Home) or in one (a league's This week page). Pure, so the
 * rules are tested without a database; `lib/data.ts` loads the rows.
 *
 * Needs you: an open exception (it blocks moves), a move waiting for Approve, a move to make by hand, what a scan found.
 * For your information: an approved move still waiting for an executor, a move that failed in the last two days.
 */
import { NEVER_BLOCKS } from "@fa/db";
import { actionLabel, periodLabel, signed } from "./format";

export type TodoKind = "exception" | "approve" | "by-hand" | "scan" | "waiting" | "failed";

export interface TodoItem {
  key: string;
  kind: TodoKind;
  leagueId: string | null;
  /** "HypeSeason · Week 7 · lineup" */
  context: string;
  title: string;
  detail?: string;
  href: string;
  at: Date;
  /** A move's ledger id and status: the site shows its Approve / Reject, Done / Skip or Cancel buttons. */
  actionId?: string;
  status?: string;
  /** The move's kind: one that cannot be taken back asks "Yes, send it" on its Approve (audit U-09). */
  actionType?: string;
  /** Whether the ladder in force lets an executor run the move's type: Approve only then, else Done / Skip (audit BUG-012). */
  executable?: boolean;
  /** For an exception: whether it holds moves (false for an informational one, `blocks: false` or never-blocking kinds). */
  blocking?: boolean;
  /** A scan's finding: the site shows its Clear button. */
  scanHitId?: string;
  /** A message the move sends from Kyle's Slack: shown in full with who gets it, beside its Approve (audit U-02). */
  message?: SlackMessage;
}

/** A Slack DM a move sends as Kyle: who gets it and every word of it. */
export interface SlackMessage {
  to: string;
  text: string;
}

/**
 * The message a move sends from Kyle's Slack, when it sends one (audit Dec 22 2026, U-02): the trade agent's pitches,
 * the counter and GM-session replies, Ask Memphis, Gwinnett's pitches (the worker's pitch-send.ts `recordPitch`: the
 * payload's `channel: "slack-dm"`, `text`, `team` and, for Gwinnett, `toName`). The words are the payload's own, the ones
 * the sender posts; the explanation's copy only when the payload has none.
 */
export function slackMessageOf(a: { payload?: unknown; explanation?: unknown }): SlackMessage | undefined {
  const p = (a.payload ?? {}) as { channel?: unknown; text?: unknown; team?: unknown; toName?: unknown; ask?: unknown };
  if (p.channel !== "slack-dm") return undefined;
  const text = typeof p.text === "string" && p.text.trim() ? p.text : (a.explanation as { message?: unknown } | null)?.message;
  if (typeof text !== "string" || !text.trim()) return undefined;
  const team = typeof p.team === "string" && p.team ? p.team : undefined;
  const name = typeof p.toName === "string" && p.toName ? p.toName : undefined;
  const to = name && team ? `${name} (${team})` : (name ?? team ?? "the other owner");
  return { to: Array.isArray(p.ask) ? `${to}, the commissioner` : to, text };
}

export interface TodoInput {
  leagues: ReadonlyArray<{ id: string; name: string }>;
  actions: ReadonlyArray<{ id: string; leagueId: string; type: string; status: string; periodKey: string; payload?: unknown; explanation: unknown; createdAt: Date; updatedAt: Date; approvalExpiresAt: Date | null }>;
  /** Each move's newest ledger note (a hold, a failure's reason). */
  notes: ReadonlyMap<string, { note: string; at: Date }>;
  exceptions: ReadonlyArray<{ id: string; leagueId: string | null; kind: string; message: string; createdAt: Date; blocks?: unknown }>;
  /** What the custom scans found and Kyle has not cleared (Oct 29 2026). */
  scanHits?: ReadonlyArray<{ id: string; leagueId: string; title: string; body: string; path: string; foundAt: Date }>;
  /** The ladder in force: may an executor run this league's moves of this type (`lib/decide.ts` ladderCheck)? Unknown = yes. */
  canRun?: (leagueId: string, type: string) => boolean;
  /** Open pauses and each league's platform: an approved move they hold says so on its card (audit U-01). */
  pauses?: HoldState["pauses"];
  platforms?: ReadonlyMap<string, string>;
  now: Date;
}

const FAILED_WINDOW_MS = 48 * 3_600_000;

type Explanation = { summary?: string; todo?: string; moves?: Array<{ name: string; from: string; to: string }>; expected?: number | { gainThisWeek?: number }; currentExpected?: number; tank?: { hurts?: boolean; line?: string } } | null;

/** One line saying what the move does, from its explanation; the type and period when it has none. */
export function moveTitle(a: { type: string; periodKey: string; explanation: unknown }): string {
  const ex = a.explanation as Explanation;
  if (ex?.summary) return ex.summary;
  if (ex?.moves?.length) return `Lineup: ${ex.moves.map((m) => `${m.name} ${m.from}→${m.to}`).join(", ")}`;
  return `${actionLabel(a.type)[0]!.toUpperCase()}${actionLabel(a.type).slice(1)} for ${periodLabel(a.periodKey) || a.periodKey}`;
}

/**
 * The projected gain the plan recorded, when it did: "+2.3 pts this week" / "+4.1 pts today". A Hawks move that would
 * change the tank says so first (the tank tracker, docs/TANK-TRACKER.md): "Hurts the tank: +1.2 wins, bottom 3 97% → 90%."
 */
export function moveGain(a: { explanation: unknown }): string | undefined {
  const ex = a.explanation as Explanation;
  const tank = typeof ex?.tank?.line === "string" && !ex.tank.line.startsWith("Tank: about the same") ? ex.tank.line : undefined;
  const pts = movePoints(ex);
  return [tank, pts].filter(Boolean).join(" · ") || undefined;
}

function movePoints(ex: Explanation): string | undefined {
  if (typeof ex?.expected === "number" && typeof ex.currentExpected === "number") return `${signed(ex.expected - ex.currentExpected)} pts projected`;
  if (ex?.expected && typeof ex.expected === "object" && typeof ex.expected.gainThisWeek === "number") return `${signed(ex.expected.gainThisWeek)} pts this week`;
  return undefined;
}

const EXCEPTION_TITLES: Record<string, string> = {
  "login-challenge": "Sign in again: the executor met a sign-in page",
  "login-required": "Sign in again: the session ran out",
  "setup-required": "Setup needed before this can run",
  "stale-data": "Data too old to act on",
  "ambiguous-write": "A save may or may not have gone through",
  "unverified-write": "A save could not be confirmed",
  "page-changed": "The site's page changed",
  "browser-unavailable": "The cloud browser could not be reached",
  "fods-read-failed": "The FODS salary read is failing",
  "jobs-stopped": "The scheduled jobs stopped",
  "ladder-drift": "Move levels differ from leagues.json",
  "fantrax-user-agent": "The Fantrax browser has no user agent set",
  "browserless-budget": "Browserless units are running low",
};

export function exceptionTitle(kind: string): string {
  return EXCEPTION_TITLES[kind] ?? kind.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/**
 * What holds an approved move (audit Dec 22 2026, U-01; lib/holds.ts reads the state for a tap's answer): the Stop
 * button, a pause on the league or the move's type, or an open exception that blocks the league, by the executors' own
 * rules (`@fa/db` isPaused: a pause with no league stops every league; openExceptions: one with no league holds every
 * league, `blocks: false` and the never-blocking kinds hold nothing). A message sent as Kyle on Slack (`trade_propose`,
 * `league_message` outside Yahoo: the worker's pitch-send.ts) checks only the pauses.
 */
export interface HoldState {
  /** Open pauses (cleared ones left out). */
  pauses: ReadonlyArray<{ leagueId: string | null; actionType: string | null }>;
  /** Open exceptions (resolved ones left out). */
  exceptions: ReadonlyArray<{ leagueId: string | null; kind: string; blocks?: unknown }>;
  /** Each league's platform, to tell a Slack message (held by pauses only) from a Yahoo trade (held by exceptions too). */
  platforms: ReadonlyMap<string, string>;
  /** Each league's name for the sentence; its id when unknown. */
  names?: ReadonlyMap<string, string>;
}

/** Messages the worker sends from Kyle's Slack: no exception holds them, only Stop and the pauses (pitch-send.ts). */
const SLACK_SENT = new Set(["trade_propose", "league_message"]);

/** Why an approved move will not run now, or undefined when nothing holds it. */
export function holdReason(row: { leagueId: string; type: string }, s: HoldState): string | undefined {
  const league = s.names?.get(row.leagueId) ?? row.leagueId;
  if (s.pauses.some((p) => p.leagueId === null)) return "Stop is on";
  if (s.pauses.some((p) => p.leagueId === row.leagueId && p.actionType === null)) return `${league} is paused`;
  if (s.pauses.some((p) => p.leagueId === row.leagueId && p.actionType === row.type)) return `${league}'s ${actionLabel(row.type)} moves are paused`;
  if (SLACK_SENT.has(row.type) && s.platforms.get(row.leagueId) !== "yahoo") return undefined;
  const blocking = s.exceptions.filter((e) => (e.leagueId === null || e.leagueId === row.leagueId) && e.blocks !== false && !NEVER_BLOCKS.has(e.kind));
  if (!blocking.length) return undefined;
  const kinds = [...new Set(blocking.map((e) => exceptionTitle(e.kind)))];
  return `held by ${kinds[0]}${kinds.length > 1 ? ` (and ${kinds.length - 1} more open problem${kinds.length > 2 ? "s" : ""})` : ""}`;
}

/**
 * A ledger note as a sentence: the validators' JSON issue list ("... roster [{"message":"Player X is not on the
 * roster."}, ...]") becomes their messages, and very long notes are cut.
 */
export function readableNote(note: string, max = 240): string {
  const at = note.indexOf("[{");
  let text = note;
  if (at >= 0) {
    try {
      const issues = JSON.parse(note.slice(at)) as Array<{ message?: string }>;
      const messages = issues.map((i) => i.message).filter((m): m is string => !!m);
      if (messages.length) text = `${note.slice(0, at).trim()}: ${messages.join(" ")}`;
    } catch {
      // not a JSON list after all: keep the note as written
    }
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A move's history page: every ledger step with its note. */
export function movePath(a: { id: string; leagueId: string }): string {
  return `/l/${encodeURIComponent(a.leagueId)}/activity/${encodeURIComponent(a.id)}`;
}

export function buildTodo(input: TodoInput): { needsYou: TodoItem[]; fyi: TodoItem[] } {
  const name = new Map(input.leagues.map((l) => [l.id, l.name]));
  const ctx = (leagueId: string | null, ...parts: string[]) => [leagueId ? (name.get(leagueId) ?? leagueId) : "All leagues", ...parts.filter(Boolean)].join(" · ");
  const exceptions: TodoItem[] = input.exceptions.map((e) => {
    // Many exceptions are informational now (a guardrail stop, a stale source, a sign-in notice): only one that holds
    // moves says "blocked" (the same rule as @fa/db openExceptions).
    const blocking = e.blocks !== false && !NEVER_BLOCKS.has(e.kind);
    return {
    key: `x:${e.id}`,
    kind: "exception" as const,
    leagueId: e.leagueId,
    blocking,
    context: ctx(e.leagueId, blocking ? "blocked" : "notice"),
    title: exceptionTitle(e.kind),
    detail: e.message,
    href: "/exceptions",
    at: e.createdAt,
    };
  });
  const moves: TodoItem[] = [];
  const fyi: TodoItem[] = [];
  const holds: HoldState = { pauses: input.pauses ?? [], exceptions: input.exceptions, platforms: input.platforms ?? new Map(), names: name };
  for (const a of input.actions) {
    const executable = input.canRun ? input.canRun(a.leagueId, a.type) : true;
    const message = slackMessageOf(a);
    const base = { leagueId: a.leagueId, context: ctx(a.leagueId, periodLabel(a.periodKey), actionLabel(a.type)), title: moveTitle(a), href: movePath(a), actionId: a.id, status: a.status, actionType: a.type, executable, ...(message ? { message } : {}) };
    const gain = moveGain(a);
    const raw = input.notes.get(a.id)?.note;
    const note = raw ? readableNote(raw) : undefined;
    if (a.status === "awaiting_approval") {
      if (a.approvalExpiresAt && a.approvalExpiresAt.getTime() <= input.now.getTime()) continue;
      // Its type left the ladder after the alert: no executor would make it, so it is a by-hand move (audit BUG-012).
      if (!executable) moves.push({ ...base, key: `a:${a.id}`, kind: "by-hand", detail: [gain, "This kind of move is off the ladder now: make it on the platform yourself, then tap Done (or Skip)."].filter(Boolean).join(" · "), at: a.createdAt });
      else moves.push({ ...base, key: `a:${a.id}`, kind: "approve", detail: [gain, "Approve or reject here or from the alert on your phone."].filter(Boolean).join(" · "), at: a.createdAt });
    } else if (a.status === "alerted") {
      // A row may say what "by hand" means for it (a contract decision: decide, post on WordPress, then Done or Skip).
      const todo = (a.explanation as Explanation)?.todo;
      moves.push({ ...base, key: `a:${a.id}`, kind: "by-hand", detail: [gain, todo ?? "Make it on the platform yourself, then tap Done here or on the alert."].filter(Boolean).join(" · "), at: a.createdAt });
    } else if (a.status === "submitted") {
      // Cancel withdraws it while no executor has run it (audit BUG-014). What holds it comes first (audit U-01): every
      // executor skips it until that is cleared, and it may then run hours after the tap.
      const hold = holdReason(a, holds);
      const held = hold ? `Approved, but nothing runs yet: ${hold}. It runs once that is cleared; Cancel withdraws it.` : undefined;
      fyi.push({ ...base, key: `a:${a.id}`, kind: "waiting", detail: [held, note ?? (held ? undefined : "Approved. The next executor pass makes it and checks it on the site; Cancel withdraws it until then.")].filter(Boolean).join(" · "), at: a.updatedAt });
    } else if (a.status === "failed" && input.now.getTime() - a.updatedAt.getTime() <= FAILED_WINDOW_MS) {
      fyi.push({ ...base, key: `a:${a.id}`, kind: "failed", detail: note ?? "Failed; nothing was saved.", at: a.updatedAt });
    }
  }
  const findings: TodoItem[] = (input.scanHits ?? []).map((h) => ({ key: `s:${h.id}`, kind: "scan", leagueId: h.leagueId, context: ctx(h.leagueId, "scan"), title: h.title, detail: h.body, href: h.path, at: h.foundAt, scanHitId: h.id }));
  const newest = (x: TodoItem, y: TodoItem) => y.at.getTime() - x.at.getTime();
  return { needsYou: [...exceptions.sort(newest), ...moves.sort(newest), ...findings.sort(newest)], fyi: fyi.sort(newest) };
}

/** "Nothing needs you" / "1 thing needs you" / "3 things need you". */
/**
 * What waits on Kyle per league, for the cards under the headline (audit BUG-231): an item with no league (an exception
 * that holds every league) counts on every card, as it does in the headline, so no card says "All clear" under it.
 */
export function waitingByLeague(items: ReadonlyArray<{ leagueId: string | null }>, leagueIds: readonly string[]): Map<string, number> {
  const everywhere = items.filter((i) => !i.leagueId).length;
  return new Map(leagueIds.map((id) => [id, everywhere + items.filter((i) => i.leagueId === id).length]));
}

export function headline(n: number): string {
  return n === 0 ? "Nothing needs you" : n === 1 ? "1 thing needs you" : `${n} things need you`;
}
