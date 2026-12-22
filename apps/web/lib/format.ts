/** Times and numbers as the pages show them: Pacific time (Kyle's), short and plain. Pure, so tested without a page. */

export const SITE_TZ = "America/Los_Angeles";

/** "Thu 8:33 PM" within the week, else "Oct 15, 8:33 PM". */
export function when(t: Date | string | null | undefined, now: Date = new Date(), tz: string = SITE_TZ): string {
  if (!t) return "never";
  const d = typeof t === "string" ? new Date(t) : t;
  if (Number.isNaN(d.getTime())) return "unknown";
  const ageDays = Math.abs(now.getTime() - d.getTime()) / 86_400_000;
  const opts: Intl.DateTimeFormatOptions = ageDays < 6 ? { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: tz } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz };
  return new Intl.DateTimeFormat("en-US", opts).format(d).replace(",", ageDays < 6 ? "" : ",");
}

/**
 * A ledger row's `platformRef` as the page shows it (audit B-39): the executors store "<address> @ <ISO instant>", and
 * the instant is UTC; here it reads in Pacific time ("... @ Dec 14, 9:05 AM PST"). Text with no ISO instant is unchanged.
 */
export function platformRefText(ref: string, tz: string = SITE_TZ): string {
  return ref.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g, (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz, timeZoneName: "short" }).format(d);
  });
}

/** "just now", "12 min ago", "3 h ago", "2 days ago" (future times read "in 5 min"). */
export function ago(t: Date | string | null | undefined, now: Date = new Date()): string {
  if (!t) return "never";
  const d = typeof t === "string" ? new Date(t) : t;
  const s = Math.round((now.getTime() - d.getTime()) / 1000);
  const future = s < 0;
  const a = Math.abs(s);
  const text = a < 60 ? "just now" : a < 3600 ? `${Math.round(a / 60)} min` : a < 48 * 3600 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86_400)} days`;
  if (text === "just now") return text;
  return future ? `in ${text}` : `${text} ago`;
}

/** The day heading on Home: "Thursday, October 22". */
export function dayHeading(now: Date = new Date(), tz: string = SITE_TZ): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz }).format(now);
}

export const signed = (x: number | undefined | null, digits = 1): string => (x === undefined || x === null || Number.isNaN(x) ? "—" : `${x >= 0 ? "+" : ""}${x.toFixed(digits)}`);
export const pct = (x: number | undefined | null): string => (x === undefined || x === null || Number.isNaN(x) ? "—" : x > 0 && x < 0.005 ? "<1%" : `${(100 * x).toFixed(0)}%`);
export const pts = (x: number | undefined | null, digits = 1): string => (x === undefined || x === null || Number.isNaN(x) ? "—" : x.toFixed(digits));

/** "2026-w07" → "Week 7"; Hawks day keys "2027-10-23" → "Oct 23". */
export function periodLabel(periodKey: string | undefined | null): string {
  if (!periodKey) return "";
  const w = /^\d{4}-w(\d+)$/.exec(periodKey);
  if (w) return `Week ${Number(w[1])}`;
  const d = /^\d{4}-(\d{2})-(\d{2})$/.exec(periodKey.replace(/^\d{4}-(?=\d{4}-)/, ""));
  if (d) return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`2000-${d[1]}-${d[2]}T12:00:00Z`));
  return periodKey;
}

/** Ledger action types in plain words. */
export function actionLabel(type: string): string {
  const labels: Record<string, string> = {
    set_lineup: "lineup",
    add: "add",
    drop: "drop",
    add_drop: "add/drop",
    waiver_claim: "waiver claim",
    trade_respond: "trade reply",
    trade_propose: "trade proposal",
    contract: "contract decision",
    gleague_bid: "G League bid",
    two_way: "two-way switch",
    fa_offer: "free-agent offer",
    gleague_drop: "G League drop",
    league_message: "message to the commissioner",
    fa_bid: "free-agent bid",
    tender: "tender decision",
    restructure: "contract restructure",
    roster_move: "roster move",
  };
  return labels[type] ?? type.replace(/_/g, " ");
}

/** Ledger statuses in plain words. */
export function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    proposed: "proposed",
    awaiting_approval: "waiting for you",
    alerted: "do it by hand",
    submitted: "approved, waiting to run",
    confirmed: "done (checked on the site)",
    reported_done: "done (you said so)",
    failed: "failed",
    expired: "expired",
    cancelled: "cancelled",
  };
  return labels[status] ?? status.replace(/_/g, " ");
}

/** Who took a ledger step, in plain words. */
export function actorLabel(actor: string): string {
  if (actor === "kyle:site") return "you, on the site";
  if (actor === "kyle:link") return "you, from the alert";
  if (actor === "kyle:slack") return "you, from Slack";
  if (/^kyle\b/i.test(actor)) return "you";
  if (actor === "policy:auto") return "automatic (level auto)";
  if (actor === "policy") return "the rules (week over, observe mode)";
  if (actor === "notifier") return "the alert";
  if (/^planner/.test(actor)) return "the planner";
  if (actor === "executor:yahoo-cloud") return "the cloud browser on Yahoo";
  if (actor === "executor:yahoo") return "the Yahoo executor";
  if (actor === "executor:fantrax") return "the Fantrax executor";
  if (/^executor/.test(actor)) return "the executor";
  if (/^pc:/.test(actor)) return "your PC's executor";
  if (/^cloud:/.test(actor)) return "the cloud browser";
  return actor;
}
