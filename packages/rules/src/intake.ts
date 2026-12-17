/**
 * The league intake (docs/LEAGUE-INTAKE.md): a new league's rules before they are known. Every rule the system needs is
 * a question with an answer slot; a Claude session reading the league's CBA, rulebook or settings page fills the
 * answers, each with the page and the exact words it came from, and marks what it is unsure of. The checks here are
 * deterministic (hard rule 2: an AI reading of a rulebook is never the only check): every answer cites a source the
 * intake lists, every quote is found word for word in that source's text when the repo holds it, every answer has the
 * shape its field needs, and nothing still open is passed off as settled. When every required field is answered, the
 * intake becomes a draft ruleset (`promoteIntake`), with each doubt carried as a provision for the commissioner.
 */
import { z } from "zod";
import { checkRuleset, type RulesetIssue } from "./load";
import { Cap, Provision, Ruleset, RULESET_SCHEMA_ID, Scoring, SourceDoc, SourceRef, StarterSlot, UsageLimit } from "./schema";

export const INTAKE_SCHEMA_ID = "fantasy-autopilot/league-intake@1" as const;

/** What an answer must look like. `json:<name>` answers are checked against that part of the ruleset schema. */
export const FIELD_KINDS = ["text", "boolean", "integer", "number", "date", "enum", "text-list", "json:scoring", "json:starters", "json:limits", "json:cap", "json:provisions"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const IntakeField = z.object({
  id: z.string().regex(/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/),
  section: z.string().min(1),
  question: z.string().min(1),
  /** What the system does with the answer: why it is asked. */
  why: z.string().min(1),
  kind: z.enum(FIELD_KINDS),
  options: z.array(z.string().min(1)).optional(),
  /** Needed before a ruleset can be built from the intake. */
  required: z.boolean(),
  /**
   * unknown: not read yet. answered: read, with its source. doubt: read, but the wording is unclear or two documents
   * disagree (the answer is the best reading, never used as settled). ask-commissioner: the documents do not say.
   */
  status: z.enum(["unknown", "answered", "doubt", "ask-commissioner"]),
  answer: z.unknown().optional(),
  source: SourceRef.optional(),
  /** For a doubt or an ask-commissioner field: the question to put to the commissioner, in a sentence. */
  commissionerQuestion: z.string().optional(),
  note: z.string().optional(),
});
export type IntakeField = z.infer<typeof IntakeField>;

/** A source of the intake: a ruleset source, plus where the repo keeps its text for the quote check. */
export const IntakeSource = SourceDoc.extend({ textPath: z.string().optional() });
export type IntakeSource = z.infer<typeof IntakeSource>;

export const LeagueIntake = z.object({
  schema: z.literal(INTAKE_SCHEMA_ID),
  /** The league id it will be registered under (leagues/leagues.json); a template's is a placeholder. */
  leagueId: z.string().min(1),
  sport: z.enum(["nfl", "nba", "mlb"]),
  template: z.boolean().default(false),
  note: z.string().optional(),
  sources: z.array(IntakeSource),
  fields: z.array(IntakeField).min(1),
  /** Rules found in the documents that no field asks about: carried into the ruleset's provisions as they are. */
  provisions: z.array(Provision).default([]),
});
export type LeagueIntake = z.infer<typeof LeagueIntake>;

export interface IntakeIssue {
  severity: "error" | "warning";
  code: string;
  field?: string;
  message: string;
}

export interface IntakeReport {
  ok: boolean;
  counts: Record<IntakeField["status"], number>;
  /** Required fields not answered yet (unknown), by section. */
  blocking: Array<{ id: string; section: string; question: string }>;
  /** Questions for the commissioner: every doubt and ask-commissioner field. */
  forCommissioner: Array<{ id: string; status: "doubt" | "ask-commissioner"; question: string }>;
  quotes: { checked: number; found: number; unchecked: number };
  issues: IntakeIssue[];
}

// ─── quotes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Lower case, one kind of quote mark and dash, no soft hyphens or line-break hyphenation, single spaces. */
export function normalizeForQuote(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/­/g, "")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Is the quote in the text, word for word (after `normalizeForQuote`)? An ellipsis ("..." or "…") in the quote marks a
 * cut: each part must appear, in order. Square-bracketed insertions ("[the team]") are the reader's words and skipped.
 * `spacing`: found only once every space is ignored, as a PDF's text often splits words ("us ed", "1 -6"); still the
 * same words. A quote that leaves out or changes words is `missing`.
 */
export function quoteMatch(quote: string, text: string): "exact" | "spacing" | "missing" {
  const parts = normalizeForQuote(quote.replace(/\[[^\]]*\]/g, "…"))
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.replace(/^["']|["']$/g, "").trim())
    .filter((p) => p.length > 0);
  if (!parts.length) return "missing";
  const inOrder = (hay: string, ps: readonly string[]) => {
    let from = 0;
    for (const p of ps) {
      const at = hay.indexOf(p, from);
      if (at < 0) return false;
      from = at + p.length;
    }
    return true;
  };
  const hay = normalizeForQuote(text);
  if (inOrder(hay, parts)) return "exact";
  const tight = (x: string) => x.replace(/\s+/g, "");
  return inOrder(tight(hay), parts.map(tight)) ? "spacing" : "missing";
}

export function quoteFound(quote: string, text: string): boolean {
  return quoteMatch(quote, text) !== "missing";
}

export interface RulesetQuoteReport {
  /** Quotes whose source has its text in `texts`. */
  checked: number;
  /** Quotes whose source has no text here: counted, never taken as found. */
  unchecked: number;
  /** Quotes that are not in their source word for word: where in the ruleset, the source and the quote. */
  notVerbatim: Array<{ at: string; source: string; quote: string }>;
}

/**
 * The intake's word-for-word check for a ruleset (audit H-15): every citation's quote against its source document's
 * text (`texts`: source id to full text). A paraphrase presented as a quote is listed, never passed; the admin desk
 * shows these quotes to Kyle as the league's wording.
 */
export function checkRulesetQuotes(rs: Ruleset, texts: ReadonlyMap<string, string>): RulesetQuoteReport {
  const report: RulesetQuoteReport = { checked: 0, unchecked: 0, notVerbatim: [] };
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${path}[${(v as { id?: string } | null)?.id ?? i}]`));
    const o = node as Record<string, unknown>;
    if (typeof o.source === "string" && typeof o.quote === "string") {
      const text = texts.get(o.source);
      if (text === undefined) report.unchecked++;
      else {
        report.checked++;
        if (!quoteFound(o.quote, text)) report.notVerbatim.push({ at: path, source: o.source, quote: o.quote });
      }
    }
    for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
  };
  const { sources: _docs, ...body } = rs;
  walk(body, "");
  return report;
}

// ─── answer shapes ───────────────────────────────────────────────────────────────────────────────────────────────────

const ANSWER_SCHEMAS: Record<FieldKind, z.ZodType> = {
  text: z.string().min(1),
  boolean: z.boolean(),
  integer: z.number().int(),
  number: z.number(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  enum: z.string().min(1),
  "text-list": z.array(z.string().min(1)),
  "json:scoring": Scoring,
  "json:starters": z.array(StarterSlot).min(1),
  "json:limits": z.array(UsageLimit),
  "json:cap": Cap,
  "json:provisions": z.array(Provision),
};

function answerProblem(f: IntakeField): string | undefined {
  const res = ANSWER_SCHEMAS[f.kind].safeParse(f.answer);
  if (!res.success) return z.prettifyError(res.error);
  if (f.kind === "enum" && f.options && !f.options.includes(f.answer as string)) return `"${String(f.answer)}" is not one of ${f.options.join(", ")}`;
  return undefined;
}

// ─── the check ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Check an intake. `texts` maps a source id to its full text (read by the caller from `textPath`); a quote whose source
 * has no text here is counted as unchecked, never as found.
 */
export function checkIntake(intake: LeagueIntake, texts: ReadonlyMap<string, string> = new Map()): IntakeReport {
  const issues: IntakeIssue[] = [];
  const sourceIds = new Set(intake.sources.map((s) => s.id));
  const counts: IntakeReport["counts"] = { unknown: 0, answered: 0, doubt: 0, "ask-commissioner": 0 };
  const quotes = { checked: 0, found: 0, unchecked: 0 };
  const seen = new Set<string>();

  const checkRef = (where: string, ref: SourceRef, field?: string) => {
    if (!sourceIds.has(ref.source)) {
      issues.push({ severity: "error", code: "unknown-source", ...(field ? { field } : {}), message: `${where} cites source "${ref.source}", which the intake does not list.` });
      return;
    }
    if (!ref.quote) return;
    const text = texts.get(ref.source);
    if (text === undefined) {
      quotes.unchecked++;
      return;
    }
    quotes.checked++;
    if (quoteFound(ref.quote, text)) quotes.found++;
    else issues.push({ severity: "error", code: "quote-not-found", ...(field ? { field } : {}), message: `${where}: the quote is not in ${ref.source}'s text word for word: "${ref.quote.slice(0, 120)}"` });
  };

  for (const f of intake.fields) {
    counts[f.status]++;
    if (seen.has(f.id)) issues.push({ severity: "error", code: "duplicate-field", field: f.id, message: `Field ${f.id} is listed twice.` });
    seen.add(f.id);
    if (f.kind === "enum" && !f.options?.length) issues.push({ severity: "error", code: "enum-options", field: f.id, message: `Field ${f.id} is a choice but lists no options.` });
    if (f.status === "unknown") {
      if (f.answer !== undefined) issues.push({ severity: "error", code: "unknown-with-answer", field: f.id, message: `Field ${f.id} is unknown but holds an answer; mark it answered (with its source) or doubt.` });
      continue;
    }
    if (f.status !== "ask-commissioner" || f.answer !== undefined) {
      if (f.answer === undefined) issues.push({ severity: "error", code: "no-answer", field: f.id, message: `Field ${f.id} is ${f.status} without an answer.` });
      else {
        const problem = answerProblem(f);
        if (problem) issues.push({ severity: "error", code: "answer-shape", field: f.id, message: `Field ${f.id}'s answer has the wrong shape: ${problem}` });
      }
    }
    if (!f.source) {
      if (f.status !== "ask-commissioner") issues.push({ severity: "error", code: "no-source", field: f.id, message: `Field ${f.id} is ${f.status} but cites no source (hard rule 2: every rule cites its document).` });
    } else {
      checkRef(`Field ${f.id}`, f.source, f.id);
      const doc = intake.sources.find((s) => s.id === f.source!.source);
      if (doc && (doc.kind === "cba" || doc.kind === "rulebook") && !f.source.quote && f.status === "answered") {
        issues.push({ severity: "warning", code: "no-quote", field: f.id, message: `Field ${f.id} cites ${doc.id} without the words it rests on; add the quote so it can be checked.` });
      }
    }
    if ((f.status === "doubt" || f.status === "ask-commissioner") && !f.commissionerQuestion) {
      issues.push({ severity: "warning", code: "no-question", field: f.id, message: `Field ${f.id} is ${f.status}: write the question for the commissioner.` });
    }
  }
  // Sources inside structured answers (scoring rules, starters' roster source, limits, provisions) are checked too.
  for (const f of intake.fields) {
    if (f.answer === undefined || !f.kind.startsWith("json:")) continue;
    for (const [path, ref] of nestedRefs(f.answer)) checkRef(`Field ${f.id} ${path}`, ref, f.id);
  }
  for (const p of intake.provisions) checkRef(`Provision ${p.id}`, p.source);
  for (const s of intake.sources) {
    if (s.textPath && !texts.has(s.id)) issues.push({ severity: "warning", code: "text-missing", message: `Source ${s.id} names its text at ${s.textPath}, but it was not read: its quotes stay unchecked.` });
  }

  const blocking = intake.fields.filter((f) => f.required && f.status === "unknown").map((f) => ({ id: f.id, section: f.section, question: f.question }));
  const forCommissioner = intake.fields
    .filter((f): f is IntakeField & { status: "doubt" | "ask-commissioner" } => f.status === "doubt" || f.status === "ask-commissioner")
    .map((f) => ({ id: f.id, status: f.status, question: f.commissionerQuestion ?? f.question }));
  return { ok: !issues.some((i) => i.severity === "error"), counts, blocking, forCommissioner, quotes, issues };
}

/** Every SourceRef inside a structured answer, with a readable path. */
function nestedRefs(x: unknown, path = ""): Array<[string, SourceRef]> {
  const out: Array<[string, SourceRef]> = [];
  if (Array.isArray(x)) x.forEach((v, i) => out.push(...nestedRefs(v, `${path}[${i}]`)));
  else if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) {
      if (k === "source" && v && typeof v === "object" && typeof (v as { source?: unknown }).source === "string") {
        const ref = SourceRef.safeParse(v);
        if (ref.success) out.push([`${path}.source`.replace(/^\./, ""), ref.data]);
      } else out.push(...nestedRefs(v, path ? `${path}.${k}` : k));
    }
  }
  return out;
}

// ─── promotion to a draft ruleset ────────────────────────────────────────────────────────────────────────────────────

/** The fields a ruleset is built from (ids in the template); each section's source is its first field's. */
export const RULESET_FIELDS = {
  platform: "league.platform",
  season: "league.season",
  fromDate: "league.firstDay",
  scoring: "scoring.rules",
  starters: "roster.starters",
  bench: "roster.bench",
  irCount: "roster.ir",
  irStatuses: "roster.irStatuses",
  minorsCount: "roster.minors",
  minorsEligibility: "roster.minorsEligibility",
  cadence: "lineup.cadence",
  lock: "lineup.lock",
  waiverType: "waivers.type",
  faabBudget: "waivers.faabBudget",
  faabMinBid: "waivers.faabMinBid",
  clearDays: "waivers.clearDays",
  tradeDeadline: "trades.deadline",
  tradeReview: "trades.review",
  limits: "limits.usage",
  cap: "contracts.cap",
} as const;

export interface PromoteResult {
  ruleset?: Ruleset;
  /** Required fields still unknown: nothing is built while any is. */
  missing: string[];
  issues: Array<IntakeIssue | RulesetIssue>;
}

/**
 * Build the draft ruleset (version 1, status draft: Kyle accepts it) from an intake whose required fields are all
 * answered or in doubt. A doubt's answer is used as the best reading and the field becomes a `disputed` provision; an
 * ask-commissioner field without an answer is left out and becomes an `ask-commissioner` provision. A template is never
 * promoted.
 */
export function promoteIntake(intake: LeagueIntake, texts: ReadonlyMap<string, string> = new Map()): PromoteResult {
  const report = checkIntake(intake, texts);
  const missing = intake.fields.filter((f) => f.required && (f.status === "unknown" || (f.status === "ask-commissioner" && f.answer === undefined))).map((f) => f.id);
  if (intake.template) return { missing: [...missing, "(a template is copied to the league's folder, not promoted)"], issues: report.issues };
  if (missing.length || !report.ok) return { missing, issues: report.issues };

  const byId = new Map(intake.fields.map((f) => [f.id, f]));
  const val = <T>(id: string): T | undefined => {
    const f = byId.get(id);
    return f && f.answer !== undefined ? (f.answer as T) : undefined;
  };
  const src = (id: string): SourceRef => {
    const f = byId.get(id);
    if (!f?.source) throw new Error(`promoteIntake: ${id} has no source`);
    return f.source;
  };
  const F = RULESET_FIELDS;
  const waiverType = val<string>(F.waiverType)!;
  const faab = waiverType === "faab" ? { budget: val<number>(F.faabBudget) ?? 0, minBid: val<number>(F.faabMinBid) ?? 0 } : undefined;
  const minorsCount = val<number>(F.minorsCount);
  const candidate = {
    schema: RULESET_SCHEMA_ID,
    leagueId: intake.leagueId,
    version: 1,
    status: "draft",
    sport: intake.sport,
    platform: val<string>(F.platform),
    effective: { season: val<number>(F.season), ...(val<string>(F.fromDate) ? { fromDate: val<string>(F.fromDate) } : {}) },
    sources: intake.sources.map(({ textPath: _t, ...s }) => s),
    scoring: val(F.scoring),
    roster: {
      starters: val(F.starters),
      bench: val<number>(F.bench),
      ir: { count: val<number>(F.irCount) ?? 0, eligibleStatuses: val<string[]>(F.irStatuses) ?? [] },
      ...(minorsCount !== undefined && minorsCount > 0 ? { minors: { count: minorsCount, eligibility: val<string>(F.minorsEligibility) ?? "the league's rule (see its source)", source: src(F.minorsCount) } } : {}),
      source: src(F.starters),
    },
    lineup: { cadence: val(F.cadence), lock: val(F.lock), source: src(F.cadence) },
    waivers: { type: waiverType, ...(val<number>(F.clearDays) !== undefined ? { clearDays: val<number>(F.clearDays) } : {}), ...(faab ? { faab } : {}), source: src(F.waiverType) },
    trades: { deadline: val<string>(F.tradeDeadline) ?? null, review: val<string>(F.tradeReview) ?? "none", source: src(F.tradeReview) },
    limits: val(F.limits) ?? [],
    ...(val(F.cap) !== undefined ? { cap: val(F.cap) } : {}),
    provisions: [
      ...intake.provisions,
      ...intake.fields
        .filter((f) => f.status === "doubt" || f.status === "ask-commissioner")
        .map((f) => ({
          id: `intake-${f.id.replace(/\./g, "-")}`,
          summary: `${f.question}${f.answer !== undefined ? ` Best reading: ${JSON.stringify(f.answer)}.` : ""}${f.commissionerQuestion ? ` Ask: ${f.commissionerQuestion}` : ""}`,
          status: f.status === "doubt" ? "disputed" : "ask-commissioner",
          source: f.source ?? { source: intake.sources[0]?.id ?? "unknown", note: "no document says; asked of the commissioner" },
        })),
    ],
  };
  const parsed = Ruleset.safeParse(candidate);
  if (!parsed.success) return { missing, issues: [...report.issues, { severity: "error", code: "shape", message: z.prettifyError(parsed.error) }] };
  const issues = checkRuleset(parsed.data);
  return { ruleset: parsed.data, missing, issues: [...report.issues, ...issues] };
}
