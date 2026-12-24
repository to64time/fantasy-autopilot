/**
 * Slack button clicks (the route is app/api/slack/interact/route.ts). The button value is the same signed approval
 * link path as the alert's; Slack's own signature is checked first, then the approval key and the token.
 *
 * Slack wants a 200 within 3 seconds and ignores any message in the body of a `block_actions` answer: replies go to
 * the payload's `response_url`. So the click is acknowledged at once with an empty 200, and the decision, the wakes
 * and the "Recorded ..." reply run after the answer is sent (`defer`: Next's `after()`, which Vercel keeps alive with
 * `waitUntil`) (audit BUG-038). No reply in Slack means nothing was recorded; the button still works for another tap.
 * Pure of Next, so tested with an in-memory database and a recorded `fetch`.
 */
import { type Db, applyDecision } from "@fa/db";
import { approvalSecretProblem, tokenActionIds, verifyApproval, verifySlackSignature } from "@fa/notify";
import { DONE_UNDO_HINT, refusedText, screenDecision } from "./decide";
import { afterApproveText } from "./holds";
import { wakeExecutors } from "./wake";

export interface SlackInteractDeps {
  db: () => Db;
  /** Runs work after the response is sent (Next's `after`); tests collect and await it. */
  defer: (task: () => Promise<void>) => void;
  fetch?: typeof fetch;
  wake?: (db: Db, actionIds: readonly string[]) => Promise<{ woken: string[] }>;
  now?: Date;
  log?: (message: string) => void;
}

interface InteractPayload {
  type?: string;
  actions?: Array<{ value?: string }>;
  response_url?: string;
  /** Who tapped (Slack's member id). */
  user?: { id?: unknown };
}

/**
 * The member a tap must come from (audit #12): `SLACK_CHANNEL`, the alerts' destination, when it is a member id (a DM to
 * Kyle, `U…`). Unset, or a channel id, and every signed tap is taken as before: safe while the alerts go only to his DM,
 * where nobody else can see the buttons. Setting `SLACK_CHANNEL` on Vercel too (the same value as on Trigger.dev) turns
 * the check on.
 */
export function slackApprover(env: Record<string, string | undefined> = process.env): string | undefined {
  const c = env.SLACK_CHANNEL?.trim();
  return c && /^[UW][A-Z0-9]{2,}$/.test(c) ? c : undefined;
}

/** Only Slack's own webhook host gets a reply: the payload is signed, but a reply never goes anywhere else. */
export function slackResponseUrl(x: unknown): string | undefined {
  if (typeof x !== "string") return undefined;
  try {
    const u = new URL(x);
    return u.protocol === "https:" && (u.hostname === "hooks.slack.com" || u.hostname === "hooks.slack-gov.com") ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const ack = () => new Response(null, { status: 200 });

/** The answer when recording a tap fails: the approval link's own sentence (app/a/[token]/route.ts). */
export const NOT_RECORDED = "Not recorded: an error on the site. Try again, or decide on the site's to-do.";

export async function slackInteract(req: Request, deps: SlackInteractDeps): Promise<Response> {
  const log = deps.log ?? ((m: string) => console.error(m));
  const raw = await req.text();
  const ts = req.headers.get("x-slack-request-timestamp") ?? "";
  const sig = req.headers.get("x-slack-signature") ?? "";
  const signing = process.env.SLACK_SIGNING_SECRET;
  if (!signing || !verifySlackSignature(signing, ts, raw, sig, deps.now)) return new Response("bad signature", { status: 401 });
  // Without a usable approval key nothing is verified (a token signed with an empty key would pass): refuse (audit BUG-040).
  const problem = approvalSecretProblem(process.env.APPROVAL_SECRET);
  if (problem) return new Response(problem, { status: 500 });
  const secret = process.env.APPROVAL_SECRET!;

  let payload: InteractPayload;
  try {
    payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "{}") as InteractPayload;
  } catch {
    return new Response("bad payload", { status: 400 });
  }
  // Signed but not an object (`null`, a number, a list): a 400, not a 500 (audit BUG-202).
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return new Response("bad payload", { status: 400 });
  const responseUrl = slackResponseUrl(payload.response_url);
  const reply = async (text: string) => {
    if (!responseUrl) {
      log(`slack interact: no Slack response_url to answer on (${payload.response_url === undefined ? "missing" : "not Slack's host"}): ${text}`);
      return;
    }
    try {
      const res = await (deps.fetch ?? fetch)(responseUrl, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ replace_original: false, text }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) log(`slack interact: response_url answered ${res.status}`);
    } catch (e) {
      log(`slack interact: response_url failed: ${(e as Error).message}`);
    }
  };

  // Signed by Slack but tapped by someone the alerts are not for: nothing is recorded.
  const approver = slackApprover();
  if (approver && payload.user?.id !== approver) {
    deps.defer(() => reply("Only the account these alerts go to can decide them. Nothing was recorded."));
    return ack();
  }

  const first = Array.isArray(payload.actions) ? payload.actions[0] : undefined;
  const value = typeof first?.value === "string" ? first.value : "";
  const token = value.split("/a/")[1] ?? value;
  const v = verifyApproval(secret, token, deps.now);
  if (!v.ok) {
    deps.defer(() => reply(`Link ${v.reason}${v.reason === "expired" ? ": approve on the site's to-do instead." : "."}`));
    return ack();
  }

  deps.defer(async () => {
    try {
      const d = deps.db();
      // The site's own pre-check (audit BUG-198): an Approve the executor would fail is refused, the move stays waiting.
      const screen = await screenDecision(d, tokenActionIds(v.token), v.token.decision, deps.now ?? new Date());
      if (!screen.allowed.length) {
        await reply(refusedText(screen.refused));
        return;
      }
      const notApproved = screen.refused.length ? ` ${refusedText(screen.refused)}` : "";
      const r = await applyDecision(d, { actionIds: screen.allowed, decision: v.token.decision, actor: "kyle:slack" });
      const approved = r.outcomes.filter((o) => o.ok && o.status === "submitted").map((o) => o.actionId);
      const wake = await (deps.wake ?? wakeExecutors)(d, approved);
      const text = r.applied
        ? `Recorded ${v.token.decision} for ${r.applied} move${r.applied > 1 ? "s" : ""}${r.outcomes.length > r.applied ? ` (${r.outcomes.length - r.applied} already handled)` : ""}.${notApproved}${await afterApproveText(d, approved, wake.woken, deps.now ?? new Date())}${v.token.decision === "done" ? DONE_UNDO_HINT : ""}`
        : `Already handled (${r.outcomes.map((o) => o.reason ?? "ok").join(", ")}).${notApproved}`;
      await reply(text);
    } catch (e) {
      // The detail goes to the site's log only; Slack gets the approval link's fixed sentence (audit S-08: it used to
      // carry the first 200 characters of the driver's own message).
      log(`slack interact: recording ${v.token.decision} failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      await reply(NOT_RECORDED);
    }
  });
  return ack();
}
