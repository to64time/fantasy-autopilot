/**
 * A summer date announced on Slack (Kyle's build F, Dec 5 2026: "Cap tab + pushes"; docs/OFFSEASON-PLANNER.md → Summer
 * 2027): a post in the league's channels (announcements, #general, the commissioner's help and payroll channels; never a
 * DM, the trade block, the agents, the deal feeds or Kyle's own) that names a step of the summer plan and a date is one
 * push, once per post, saying which step of his plan it dates and the room after it. Words and dates by fixed rules (no
 * fit, no guess): a post with a step word but no date, or a date but no step word, pushes nothing.
 */
import type { TalkPost, TalkPush } from "./league-talk";
import type { SummerPlan, SummerStep } from "./summer-plan";

export type SummerDateStep = SummerStep["id"] | "offseason";

/** The steps' words, in plan order (a post naming several is dated for each; the push names the first). */
const STEP_WORDS: ReadonlyArray<{ step: SummerDateStep; label: string; res: readonly RegExp[] }> = [
  { step: "options", label: "options and qualifying offers", res: [/\b(?:team|player|rookie)[- ]options?\b|\bqualifying offers?\b/i, /\bQOs?\b/] },
  { step: "renounce", label: "cap holds and renouncements", res: [/\brenounc\w*|\bcap[- ]holds?\b/i] },
  { step: "sign-and-trade", label: "sign-and-trades", res: [/\bsign[- ]and[- ]trades?\b/i, /\bS&Ts?\b/] },
  { step: "room", label: "free agency", res: [/\bfree[- ]agen(?:cy|ts?)\b|\bmoratorium\b/i, /\b[RU]FAs?\b/] },
  { step: "resign-last", label: "re-signings", res: [/\bre-?sign(?:s|ing|ings)?\b|\bbird rights\b/i] },
  { step: "picks", label: "the rookie draft", res: [/\b(?:rookie|nba|entry) draft\b|\bdraft lottery\b|\blottery\b|\bthe draft\b(?!\s*picks?)/i] },
  { step: "offseason", label: "the offseason", res: [/\boff-?season\b|\bsummer\b/i] },
];

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** "June 25", "Jun. 25th", "6/25", "06/25/2027" (a month 1-12 and a day 1-31; "50/50" is no date). */
const DATE = new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b(?:0?[1-9]|1[0-2])/(?:0?[1-9]|[12]\\d|3[01])(?:/(?:\\d{4}|\\d{2}))?\\b`, "i");

/** The channels a summer date is read from: never a DM, the trade block, the agents or the deal and roster feeds. */
const READ_KINDS: ReadonlySet<TalkPost["kind"]> = new Set(["announcement", "general", "other"]);

export interface SummerDate {
  steps: Array<{ step: SummerDateStep; label: string }>;
  /** The first date in the post, as written. */
  date: string;
}

/** The summer steps and the date a post names; undefined when it names no step or no date, or is not read for one. */
export function summerDateOf(p: Pick<TalkPost, "kind" | "mine" | "text">): SummerDate | undefined {
  if (p.mine || !READ_KINDS.has(p.kind)) return undefined;
  const date = p.text.match(DATE)?.[0];
  if (!date) return undefined;
  const steps = STEP_WORDS.filter((w) => w.res.some((re) => re.test(p.text))).map((w) => ({ step: w.step, label: w.label }));
  return steps.length ? { steps, date } : undefined;
}

/** The summer a date belongs to: the coming one (from July on, the next year's). */
export function summerYear(today: string): number {
  const [y, m] = today.split("-").map(Number);
  return m! >= 7 ? y! + 1 : y!;
}

const excerpt = (s: string, n = 260) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const M = (d: number) => `${d < 0 ? "-" : ""}$${(Math.abs(d) / 1e6).toFixed(Math.abs(d) >= 1e7 ? 1 : 2)}M`;

/** One push per post naming a summer step and a date; with the plan, which step of it and the room after. */
export function summerDatePushes(posts: readonly TalkPost[], ctx: { year: number; plan?: Pick<SummerPlan, "steps" | "growth">; path?: string }): TalkPush[] {
  const out: TalkPush[] = [];
  for (const p of posts) {
    const d = summerDateOf(p);
    if (!d) continue;
    const who = p.teamName ?? p.author;
    const first = d.steps[0]!;
    const planned = ctx.plan?.steps ?? [];
    const lines = [`"${excerpt(p.text)}" (${who} in #${p.channel.name ?? "a channel"})`, `The date in it: ${d.date}.`];
    for (const s of d.steps) {
      const k = planned.findIndex((x) => x.id === s.step || (s.step === "resign-last" && x.id === "resign-first"));
      const step = planned[k];
      if (step) lines.push(`Step ${k + 1} of your summer plan, "${step.title}": ${step.items.length} item${step.items.length === 1 ? "" : "s"}, ${step.room[0]! >= 0 ? `${M(step.room[0]!)} room` : `${M(-step.room[0]!)} over the cap`} after it on this season's lines.`);
      else if (s.step !== "offseason" && ctx.plan) lines.push(`Your summer plan has nothing for ${s.label} yet.`);
    }
    lines.push("The Cap tab has the summer's steps in order. Nothing is posted or moved: every step is yours to make on WordPress.");
    out.push({ postId: p.id, ...(p.teamId ? { teamId: p.teamId } : {}), title: `Summer ${ctx.year}: a date for ${first.label} (${d.date})`, body: lines.join("\n"), path: ctx.path ?? "/l/hawks/cap#summer" });
  }
  return out;
}
