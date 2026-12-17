/**
 * Fantrax's own JSON API, as its web app uses it: one POST to `/fxpa/req?leagueId=<id>` carrying
 * `{ msgs: [{ method, data }] }`, answered with `{ responses: [{ data } | { pageError }] }`. The session is a cookie
 * (Kyle's own sign-in; the connector never logs in and never sees a password). Read methods are `get*`; the one
 * write the daily-lineup slice uses is `confirmOrExecuteTeamRosterChanges`, learned from a change Kyle made himself
 * on Oct 21 2026 (fixtures/hawks/fantrax/recorded-lineup-change-2026-10-21.json, docs/fantrax-survey.md).
 *
 * Fantrax's terms bar automated access, like Yahoo's. Kyle's decision (Oct 21 2026): same as Yahoo — reads and
 * lineup writes from a browser or cookie signed in as him, behind the ledger, the re-read and Approve.
 */
export const FANTRAX_ORIGIN = "https://www.fantrax.com";

export interface FantraxTransport {
  /** POST a JSON body to a Fantrax url and return the response text and status. */
  post(url: string, body: unknown): Promise<{ status: number; text: string; finalUrl: string }>;
}

/** Methods the connector may call. Anything else is refused before it leaves. */
export const ALLOWED_METHODS = new Set(["getFantasyLeagueInfo", "getTeamRosterInfo", "getStandings", "getFantasyTeams", "getLeagueRulesOld", "getPlayerProfile", "getPlayerStats", "confirmOrExecuteTeamRosterChanges"]);
/** The write methods among them: every call is logged and only setLineup may issue one. */
export const WRITE_METHODS = new Set(["confirmOrExecuteTeamRosterChanges"]);

export class ForbiddenMethodError extends Error {
  constructor(public readonly method: string) {
    super(`Refusing to call Fantrax method "${method}": not in the connector's allow list.`);
    this.name = "ForbiddenMethodError";
  }
}

/**
 * Thrown before a request leaves: nothing reached Fantrax. A write step that sees one never says "posted" (audit
 * BUG-017). `FantraxBrowserUnavailableError` is one; a sign-in stop the transport hits before sending is the other,
 * flagged on `LoginRequiredError.beforeSend` (it stays a LoginRequiredError so the jobs still raise the sign-in
 * exception). `nothingSent` tells both.
 */
export class FantraxNotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FantraxNotSentError";
  }
}

/**
 * The transport itself failed during a request (the Browserless connection dropped, the in-page fetch timed out): no
 * answer came back. Not a not-sent error: for a write the request may have left. For a read or a preview, which change
 * nothing, `setLineup` treats it as passing and keeps the move approved (audit BUG-115).
 */
export class FantraxTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FantraxTransportError";
  }
}

/**
 * A page error that means "signed out". Codes come with underscores ("WARNING_NOT_LOGGED_IN"), which the old test
 * (`login|sign in|not logged`) did not match: an expired cookie then read as an ordinary API error, with no sign-in
 * alert (audit, Dec 1 2026; the code's exact spelling is from public Fantrax clients, not from a capture of ours).
 */
export const isSignedOut = (text: string): boolean =>
  // Whole words only (audit B-25): "sign in" used to match inside "assigning", "re-signing" and "designing", so an
  // ordinary page error read as a sign-in. Underscores count as separators here (codes), which `\b` alone does not do.
  /(?<![a-z0-9])(?:log(?:ged)?[ _-]?in|sign(?:ed)?[ _-]?in|not[ _-]?logged(?:[ _-]?in)?|unauthori[sz]ed|not[ _-]?authori[sz]ed|session[ _-]?expired)(?![a-z0-9])/i.test(text);

/** Fantrax's own code for a signed-out request, tested before the free text. */
const SIGNED_OUT_CODE = /NOT_LOGGED_IN|LOGIN_REQUIRED|SESSION_EXPIRED/i;

export class LoginRequiredError extends Error {
  /**
   * @param beforeSend true when the stop came before the request left (the browser transport's origin-page check), so
   * nothing reached Fantrax; false when Fantrax answered a request with a sign-in (the request did leave) (audit BUG-017).
   */
  constructor(
    public readonly detail: string,
    public readonly beforeSend = false,
  ) {
    super(`Fantrax asked for a login (${detail}). Sign in on your own machine or refresh the cookie; the connector never logs in, and never answers a CAPTCHA or 2FA prompt.`);
    this.name = "LoginRequiredError";
  }
}

/** True when `e` was thrown before any request reached Fantrax (audit BUG-017). */
export function nothingSent(e: unknown): boolean {
  return e instanceof FantraxNotSentError || (e instanceof LoginRequiredError && e.beforeSend);
}

export class FantraxApiError extends Error {
  constructor(public readonly method: string, public readonly code: string, text: string) {
    super(`Fantrax ${method}: ${code} ${text}`);
    this.name = "FantraxApiError";
  }
}

export interface ApiResponse<T = unknown> {
  data?: T;
  pageError?: { code?: string; text?: string };
  [k: string]: unknown;
}

export function requestUrl(leagueId: string): string {
  return `${FANTRAX_ORIGIN}/fxpa/req?leagueId=${encodeURIComponent(leagueId)}`;
}

export class FantraxClient {
  readonly calls: Array<{ method: string; write: boolean }> = [];
  constructor(
    private readonly transport: FantraxTransport,
    readonly leagueId: string,
    private readonly opts: { allowWrites?: boolean } = {},
  ) {}

  async call<T = unknown>(method: string, data: Record<string, unknown> = {}): Promise<T> {
    if (!ALLOWED_METHODS.has(method)) throw new ForbiddenMethodError(method);
    const write = WRITE_METHODS.has(method);
    if (write && !this.opts.allowWrites) throw new ForbiddenMethodError(`${method} (writes are off for this client)`);
    // The league is this client's, whatever the caller's data says (it used to win over `leagueId`), and a write never
    // carries the commissioner's switch: Kyle is not the commissioner (audit S-07). Refused before anything is sent.
    if (data.leagueId !== undefined && data.leagueId !== this.leagueId) throw new ForbiddenMethodError(`${method} (for league ${String(data.leagueId).slice(0, 40)}, not this client's)`);
    if (write && data.adminMode !== undefined && data.adminMode !== false) throw new ForbiddenMethodError(`${method} (adminMode: commissioner controls are never used)`);
    this.calls.push({ method, write });
    const body = { msgs: [{ method, data: { ...data, leagueId: this.leagueId, ...(write ? { adminMode: false } : {}) } }] };
    const res = await this.transport.post(requestUrl(this.leagueId), body);
    if (/\/login|signin/i.test(res.finalUrl)) throw new LoginRequiredError(`redirected to ${res.finalUrl}`);
    if (res.status === 401 || res.status === 403) throw new LoginRequiredError(`status ${res.status}`);
    if (res.status >= 400) throw new FantraxApiError(method, `HTTP ${res.status}`, res.text.slice(0, 200));
    let json: { responses?: ApiResponse<T>[]; pageError?: { code?: string; text?: string } };
    try {
      json = JSON.parse(res.text);
    } catch {
      if (/<input[^>]*type=["']?password/i.test(res.text)) throw new LoginRequiredError("sign-in page instead of JSON");
      throw new FantraxApiError(method, "not-json", res.text.slice(0, 200));
    }
    const first = json.responses?.[0];
    const err = first?.pageError ?? json.pageError;
    if (err) {
      if (SIGNED_OUT_CODE.test(err.code ?? "") || isSignedOut(`${err.code ?? ""} ${err.text ?? ""}`)) throw new LoginRequiredError(err.text ?? err.code ?? "pageError");
      throw new FantraxApiError(method, err.code ?? "pageError", err.text ?? "");
    }
    if (!first || first.data === undefined) throw new FantraxApiError(method, "empty", "no response data");
    return first.data;
  }
}

/** Recorded responses for tests: method -> response data (or a function of the request data). */
export class RecordedTransport implements FantraxTransport {
  readonly posts: Array<{ url: string; body: unknown }> = [];
  constructor(private readonly responses: Record<string, unknown | ((data: Record<string, unknown>, n: number) => unknown)>) {}
  private counts = new Map<string, number>();
  async post(url: string, body: unknown): Promise<{ status: number; text: string; finalUrl: string }> {
    this.posts.push({ url, body });
    const msg = (body as { msgs: Array<{ method: string; data: Record<string, unknown> }> }).msgs[0]!;
    const n = (this.counts.get(msg.method) ?? 0) + 1;
    this.counts.set(msg.method, n);
    const r = this.responses[msg.method];
    if (r === undefined) return { status: 200, text: JSON.stringify({ responses: [{ pageError: { code: "ERROR_INVALID_REQUEST", text: `Unable to find API method '${msg.method}'` } }] }), finalUrl: url };
    const data = typeof r === "function" ? (r as (d: Record<string, unknown>, n: number) => unknown)(msg.data, n) : r;
    return { status: 200, text: JSON.stringify({ responses: [{ data }] }), finalUrl: url };
  }
}
