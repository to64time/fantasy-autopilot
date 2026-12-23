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
  /** Whether the ladder in force lets an executor run the move's type: Approve only then, else Done / Skip (audit BUG-012). */
  executable?: boolean;
  /** For an exception: whether it holds moves (false for an informational one, `blocks: false` or never-blocking kinds). */
  blocking?: boolean;
  /** A scan's finding: the site shows its Clear button. */
  scanHitId?: string;
}

export interface TodoInput {
  leagues: ReadonlyArray<{ id: string; name: string }>;
  actions: ReadonlyArray<{ id: string; leagueId: string; type: string; status: string; periodKey: string; explanation: unknown; createdAt: Date; updatedAt: Date; approvalExpiresAt: Date | null }>;
  /** Each move's newest ledger note (a hold, a failure's reason). */
  notes: ReadonlyMap<string, { note: string; at: Date }>;
  exceptions: ReadonlyArray<{ id: string; leagueId: string | null; kind: string; message: string; createdAt: Date; blocks?: unknown }>;
  /** What the custom scans found and Kyle has not cleared (Oct 29 2026). */
  scanHits?: ReadonlyArray<{ id: string; leagueId: string; title: string; body: string; path: string; foundAt: Date }>;
  /** The ladder in force: may an executor run this league's moves of this type (`lib/decide.ts` ladderCheck)? Unknown = yes. */
  canRun?: (leagueId: string, type: string) => boolean;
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
  for (const a of input.actions) {
    const executable = input.canRun ? input.canRun(a.leagueId, a.type) : true;
    const base = { leagueId: a.leagueId, context: ctx(a.leagueId, periodLabel(a.periodKey), actionLabel(a.type)), title: moveTitle(a), href: movePath(a), actionId: a.id, status: a.status, executable };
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
      // Cancel withdraws it while no executor has run it (audit BUG-014).
      fyi.push({ ...base, key: `a:${a.id}`, kind: "waiting", detail: note ?? "Approved. The next executor pass makes it and checks it on the site; Cancel withdraws it until then.", at: a.updatedAt });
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
