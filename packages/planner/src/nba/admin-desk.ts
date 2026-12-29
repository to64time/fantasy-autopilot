/**
 * The league admin desk (Kyle, Dec 8 2026: "start building the league admin desk"; design
 * https://claude.ai/artifact/CR8T6ZW8M6mxvbasXgcjSd; docs/ADMIN-DESK.md): the commissioner's rulings and the questions
 * still open for him (`leagues/hawks/admin-desk.json`, every row with its source), the fees owed, the deadlines and the
 * applications in one place. Pure functions: the worker finds Possible rulings in the hourly Slack read
 * (`rulingCandidates`), the site shows the board (`deskBoard`) and drafts the "Ask Memphis" DM (`askMemphisText`).
 * Nothing here posts, rules or changes a rule: a ruling enters the desk file (and the ruleset) only in a PR, from a post
 * Kyle confirmed.
 */
import type { CalendarSource, HawksCalendar } from "./calendar";
import { upcomingDeadlines } from "./calendar";
import type { TalkPost, TeamTalk } from "./league-talk";

export type QuestionStatus = "open" | "asked" | "answered" | "settled" | "dropped";
export const QUESTION_STATUSES: readonly QuestionStatus[] = ["open", "asked", "answered", "settled", "dropped"];

export interface DeskSource extends CalendarSource {
  url?: string;
}

export interface DeskRuling {
  id: string;
  /** "YYYY-MM-DD": the day it was ruled or read. */
  date: string;
  text: string;
  topic?: string;
  /** The question it settles (a `questions[].id`). */
  settles?: string;
  source: DeskSource;
}

export interface DeskQuestion {
  id: string;
  question: string;
  why: string;
  /** The ruleset provision it would settle. */
  provision?: string;
  status: QuestionStatus;
  /** "YYYY-MM-DD" it was sent to the commissioner. */
  askedAt?: string;
  /** The ruling that answered it. */
  answer?: string;
  note?: string;
  /** The words that touch it (a regular expression, case ignored): a commissioner post matching it is a Possible ruling. */
  words: string;
  source: DeskSource;
}

export interface AdminDesk {
  season: string;
  note?: string;
  commissioner: {
    /** The commissioner's franchise as the league talk names it. */
    team: string;
    /** A Slack name matching this (case ignored) is the commissioner's post. */
    author: string;
    /** The channels (by name) where his posts can rule; every DM with Kyle counts too. */
    channels: string[];
  };
  rulings: DeskRuling[];
  questions: DeskQuestion[];
}

export class AdminDeskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdminDeskError";
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Checks the file: every ruling and question cites a source with a locator, ids are unique, a ruling's `settles` and an
 * answered question's `answer` point at rows that exist, and every question's words compile.
 */
export function parseAdminDesk(raw: unknown): AdminDesk {
  const d = raw as Partial<AdminDesk>;
  if (!d || typeof d.season !== "string" || !Array.isArray(d.rulings) || !Array.isArray(d.questions)) throw new AdminDeskError("admin desk: season, rulings and questions are required");
  if (!d.commissioner?.team || !d.commissioner.author || !Array.isArray(d.commissioner.channels)) throw new AdminDeskError("admin desk: commissioner team, author and channels are required");
  try {
    new RegExp(d.commissioner.author, "i");
  } catch {
    throw new AdminDeskError("admin desk: commissioner.author is not a regular expression");
  }
  const cites = (s: Partial<DeskSource> | undefined, where: string) => {
    if (!s?.source || !s.locator) throw new AdminDeskError(`${where}: every row cites its source and locator`);
  };
  const ids = new Set<string>();
  const unique = (id: string | undefined, where: string) => {
    if (!id) throw new AdminDeskError(`${where}: id is required`);
    if (ids.has(id)) throw new AdminDeskError(`${where}: id "${id}" is used twice`);
    ids.add(id);
  };
  d.rulings.forEach((r, i) => {
    const where = `ruling ${i + 1} (${r.id})`;
    unique(r.id, where);
    if (!r.text) throw new AdminDeskError(`${where}: text is required`);
    if (!DAY.test(r.date ?? "")) throw new AdminDeskError(`${where}: "${r.date}" is not YYYY-MM-DD`);
    cites(r.source, where);
  });
  const rulingIds = new Set(d.rulings.map((r) => r.id));
  d.questions.forEach((q, i) => {
    const where = `question ${i + 1} (${q.id})`;
    unique(q.id, where);
    if (!q.question || !q.why) throw new AdminDeskError(`${where}: question and why are required`);
    if (!QUESTION_STATUSES.includes(q.status)) throw new AdminDeskError(`${where}: "${q.status}" is not a status`);
    if (q.status === "answered" && (!q.answer || !rulingIds.has(q.answer))) throw new AdminDeskError(`${where}: an answered question names its ruling`);
    if (q.askedAt !== undefined && !DAY.test(q.askedAt)) throw new AdminDeskError(`${where}: askedAt "${q.askedAt}" is not YYYY-MM-DD`);
    try {
      new RegExp(q.words, "i");
    } catch {
      throw new AdminDeskError(`${where}: words is not a regular expression`);
    }
    cites(q.source, where);
  });
  const questionIds = new Set(d.questions.map((q) => q.id));
  for (const r of d.rulings) if (r.settles && !questionIds.has(r.settles)) throw new AdminDeskError(`ruling ${r.id}: settles "${r.settles}", which is no question`);
  return {
    season: d.season,
    ...(d.note ? { note: d.note } : {}),
    commissioner: d.commissioner,
    rulings: [...d.rulings].sort((a, b) => b.date.localeCompare(a.date)),
    questions: d.questions,
  };
}

/** The questions still waiting on the commissioner: open (not sent yet) and asked (sent, no answer). */
export function openQuestions(desk: Pick<AdminDesk, "questions">): DeskQuestion[] {
  return desk.questions.filter((q) => q.status === "open" || q.status === "asked");
}

/** A commissioner post whose words touch an open question: shown for Kyle's Confirm, never a ruling by itself. */
export interface RulingCandidate {
  /** The post's id (`<channel>:<ts>`). */
  postId: string;
  at: string;
  author: string;
  /** "#questions-or-commish-help" or "DM". */
  where: string;
  text: string;
  permalink?: string;
  /** The open questions it touches. */
  questionIds: string[];
  /** Found by the daily GM session (docs/GM-SESSION.md), not the words match: its read of what the post settles. */
  by?: "gm-session";
  read?: string;
}

/** Is this post the commissioner's, in a place where he rules (his channels, or a DM with Kyle)? */
export function isCommissionerPost(p: Pick<TalkPost, "author" | "teamName" | "channel" | "mine">, desk: Pick<AdminDesk, "commissioner">): boolean {
  if (p.mine) return false;
  const c = desk.commissioner;
  const byHim = new RegExp(c.author, "i").test(p.author) || (!!p.teamName && p.teamName.toLowerCase() === c.team.toLowerCase());
  if (!byHim) return false;
  if (p.channel.kind === "dm" || p.channel.kind === "group-dm") return true;
  const name = (p.channel.name ?? "").replace(/^#/, "").toLowerCase();
  return c.channels.some((ch) => ch.toLowerCase() === name);
}

/**
 * The commissioner's posts that touch an open question, oldest first. `seen` holds post ids already found (any status):
 * never found twice.
 */
export function rulingCandidates(posts: readonly TalkPost[], desk: AdminDesk, seen: ReadonlySet<string> = new Set()): RulingCandidate[] {
  const open = openQuestions(desk);
  if (!open.length) return [];
  const words = open.map((q) => ({ id: q.id, re: new RegExp(q.words, "i") }));
  const out: RulingCandidate[] = [];
  for (const p of posts) {
    if (seen.has(p.id) || !isCommissionerPost(p, desk)) continue;
    const questionIds = words.filter((w) => w.re.test(p.text)).map((w) => w.id);
    if (!questionIds.length) continue;
    out.push({
      postId: p.id,
      at: p.at,
      author: p.author,
      where: p.channel.kind === "dm" || p.channel.kind === "group-dm" ? "DM" : `#${(p.channel.name ?? p.channel.id).replace(/^#/, "")}`,
      text: p.text,
      ...(p.permalink ? { permalink: p.permalink } : {}),
      questionIds,
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const clip = (t: string, n: number) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};

/** The push for one Possible ruling: his words, the question it may answer, where to confirm it. */
export function rulingCandidatePush(c: RulingCandidate, desk: Pick<AdminDesk, "questions">): { title: string; body: string; path: string } {
  const qs = c.questionIds.map((id) => desk.questions.find((q) => q.id === id)).filter((q): q is DeskQuestion => !!q);
  return {
    title: "Possible ruling from the commissioner",
    body: [
      `${c.where}: "${clip(c.text, 280)}"`,
      `It may answer: ${qs.map((q) => q.question).join(" / ")}`,
      ...(c.read ? [`GM's read: ${clip(c.read, 280)}`] : []),
      "Confirm or Not a ruling on the Admin tab. Nothing changes until you confirm it.",
    ].join("\n"),
    path: "/l/hawks/admin#possible",
  };
}

/**
 * The "Ask Memphis" DM: the chosen questions, numbered in the desk's order (the same ticks give the same DM), short
 * (Kyle, Dec 6 2026: "short and to the point"). Unknown or already-answered ids are left out; none left = undefined.
 */
export function askMemphisText(desk: Pick<AdminDesk, "questions">, ids: readonly string[]): string | undefined {
  const want = new Set(ids);
  const unique = desk.questions.filter((q) => want.has(q.id) && (q.status === "open" || q.status === "asked"));
  if (!unique.length) return undefined;
  if (unique.length === 1) return `Quick rules question: ${unique[0]!.question}`;
  return [`Quick rules questions:`, ...unique.map((q, i) => `${i + 1}) ${q.question}`)].join("\n");
}

/** A fee on the ledger (the fee rows of PRs #190 / #193): open until FODS shows it paid. */
export interface DeskFee {
  id: string;
  summary: string;
  status: string;
  /** The 48-hour deadline, when the row has one. */
  due?: string;
  at: string;
}

/** A request that needs the commissioner's OK (the DPE line on the Cap tab). */
export interface DeskApplication {
  what: string;
  status: string;
  amount?: number;
  until?: string;
}

/** What Kyle decided on a Possible ruling (league settings `adminDesk`). */
export interface CandidateDecision {
  postId: string;
  status: "confirmed" | "rejected";
  at: string;
  by: string;
}

export interface DeskBoard {
  today: string;
  /** Possible rulings waiting for Kyle's Confirm or Not a ruling, newest first. */
  possible: RulingCandidate[];
  /** Confirmed, waiting for a chat to write them into the desk and the ruleset. */
  confirmed: RulingCandidate[];
  open: DeskQuestion[];
  /** Settled without a ruling, or dropped. */
  closed: DeskQuestion[];
  rulings: DeskRuling[];
  fees: DeskFee[];
  deadlines: Array<{ id: string; date: string; title: string; daysLeft: number; source: CalendarSource }>;
  applications: DeskApplication[];
  /** One line each for a push or the weekly report. */
  summary: string;
}

/**
 * The Admin tab's board. Deadlines: the calendar's dates in the next `withinDays` (30) days. A candidate decided
 * `rejected` is left out; one whose question was answered since is left out too.
 */
export function deskBoard(input: {
  desk: AdminDesk;
  today: string;
  calendar?: HawksCalendar;
  candidates?: readonly RulingCandidate[];
  decisions?: readonly CandidateDecision[];
  fees?: readonly DeskFee[];
  applications?: readonly DeskApplication[];
  withinDays?: number;
}): DeskBoard {
  const { desk } = input;
  const open = openQuestions(desk);
  const openIds = new Set(open.map((q) => q.id));
  const decided = new Map((input.decisions ?? []).map((d) => [d.postId, d.status]));
  const live = (input.candidates ?? []).filter((c) => c.questionIds.some((id) => openIds.has(id)));
  const possible = live.filter((c) => !decided.has(c.postId)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const confirmed = live.filter((c) => decided.get(c.postId) === "confirmed").sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const deadlines = input.calendar ? upcomingDeadlines(input.calendar, input.today, input.withinDays ?? 30).map((d) => ({ id: d.id, date: d.date, title: d.title, daysLeft: d.daysLeft, source: d.source })) : [];
  const fees = [...(input.fees ?? [])];
  const applications = [...(input.applications ?? [])];
  const parts = [
    `${open.length} open question${open.length === 1 ? "" : "s"} for the commissioner`,
    possible.length ? `${possible.length} possible ruling${possible.length === 1 ? "" : "s"} to confirm` : "",
    fees.length ? `${fees.length} fee${fees.length === 1 ? "" : "s"} unpaid` : "",
    deadlines[0] ? `next: ${deadlines[0].title.split(/[:(;]/)[0]!.trim()} ${deadlines[0].daysLeft === 0 ? "today" : `in ${deadlines[0].daysLeft} day${deadlines[0].daysLeft === 1 ? "" : "s"}`}` : "",
  ].filter(Boolean);
  return {
    today: input.today,
    possible,
    confirmed,
    open,
    closed: desk.questions.filter((q) => q.status === "settled" || q.status === "dropped"),
    rulings: desk.rulings,
    fees,
    deadlines,
    applications,
    summary: parts.join("; "),
  };
}

/**
 * Kyle's DM with the commissioner, from the league talk: the newest one-to-one DM with his team, never one with a
 * deactivated member named for it (`goneIds`), with the member's Slack name when the league talk has it, so the push
 * says who it goes to (audit BUG-054, the same rule as a pitch's route).
 */
export function commissionerRoute(
  posts: ReadonlyArray<Pick<TalkPost, "channel" | "withTeamName" | "at"> & { withUserId?: string }>,
  desk: Pick<AdminDesk, "commissioner">,
  teams: ReadonlyArray<Pick<TeamTalk, "name"> & Partial<Pick<TeamTalk, "goneIds" | "ownerNames">>> = [],
): { to: string; toUser?: string; toName?: string } | undefined {
  const team = desk.commissioner.team.toLowerCase();
  const talk = teams.find((t) => t.name.toLowerCase() === team);
  const gone = new Set(talk?.goneIds ?? []);
  const dms = posts.filter((p) => p.channel.kind === "dm" && /^D[A-Z0-9]{6,12}$/.test(p.channel.id) && (p.withTeamName ?? "").toLowerCase() === team && !(p.withUserId && gone.has(p.withUserId)));
  const dm = [...dms].sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!dm) return undefined;
  const name = dm.withUserId ? talk?.ownerNames?.[dm.withUserId] : undefined;
  return { to: dm.channel.id, ...(dm.withUserId ? { toUser: dm.withUserId } : {}), ...(name ? { toName: name } : {}) };
}

/** Kyle's DM with the commissioner: `commissionerRoute`'s channel. */
export function commissionerDm(posts: Parameters<typeof commissionerRoute>[0], desk: Pick<AdminDesk, "commissioner">, teams?: Parameters<typeof commissionerRoute>[2]): string | undefined {
  return commissionerRoute(posts, desk, teams)?.to;
}
