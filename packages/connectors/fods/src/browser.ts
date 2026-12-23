/**
 * The FODS connector talks to Front Office Dynasty Sports through this interface, so the same read and
 * write code runs under Playwright on Kyle's PC, inside a Claude in Chrome session, a cloud browser, or
 * against recorded pages in tests. Implementations send Kyle's own session cookie; the connector never
 * sees a password and never logs in.
 *
 * FODS was built by someone else and Kyle is not its commissioner. His account still shows forms that
 * look commissioner-only (contract edits, injuries, acquisitions, awards, /admin). `assertAllowedWrite`
 * is the single gate every POST goes through: only the paths a team owner may use for his own team pass,
 * and the daily-lineup slice allows exactly one of them.
 */
export interface FodsBrowser {
  /** GET a page and return its HTML (after redirects; `finalUrl` tells when FODS bounced to the login page). */
  get(url: string): Promise<FetchedPage>;
  /** POST a JSON body (Content-Type application/json) and return the response as text. */
  postJson(url: string, body: unknown): Promise<FetchedPage>;
  /**
   * POST form fields the way FODS's own page sends them (`multipart`: its script's FormData, the G-League bid;
   * `urlencoded`: a plain HTML form, the player page's two-way switch). Optional: a browser without it cannot make these
   * moves (the connector says so and posts nothing).
   */
  postForm?(url: string, fields: Record<string, string>, encoding: "multipart" | "urlencoded"): Promise<FetchedPage>;
}

export interface FetchedPage {
  html: string;
  finalUrl: string;
  status: number;
  fetchedAt: Date;
}

export const FODS_ORIGIN = "https://frontofficedynastysports.com";

/**
 * A FODS id (a player's, a team's, an offer's) is a uuid. A write's page addresses are built from one (audit S-05):
 * whatever a ledger row carries, only a uuid goes into a path, so a row with free text in its id can never steer the
 * signed-in browser to another FODS page.
 */
export const FODS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isFodsId = (id: unknown): id is string => typeof id === "string" && FODS_ID.test(id);
/** The id, or a throw: for the functions that build a page address from one. */
export function fodsId(id: string): string {
  if (!isFodsId(id)) throw new Error(`not a FODS id: ${JSON.stringify(String(id).slice(0, 60))}`);
  return id;
}

/** Write paths a team owner may use for his own team. The daily-lineup slice allows only the first. */
export const ALLOWED_WRITE_PATHS = ["/nba/lineup/submit"] as const;

/**
 * The writes the connector can make, each one path. `lineup` is always on; the G-League ones only when the caller
 * names them (Kyle, Dec 6 2026: "so lets build it out where you can do it": the system bids in G-League free agency and
 * switches his G-League signings to two-way, each behind his Approve until he says otherwise). Never a call-up.
 */
export type FodsWriteKind = "lineup" | "gleague-bid" | "two-way" | "fa-offer" | "gleague-waive" | "baseball-lineup" | "baseball-roster-move" | "baseball-bid" | "baseball-restructure";
export const WRITE_PATHS: Readonly<Record<FodsWriteKind, RegExp>> = {
  // Gwinnett's daily lineup on FODS's baseball side (Kyle, Dec 11 2026: "all of them if you can", the coordinator's list
  // with "in-season lineups and pickups on autopilot"; docs/BASEBALL-LINEUPS.md): the Lineup page's own form, on
  // Gwinnett's own team only (`setBaseballLineup`).
  "baseball-lineup": /^\/baseball\/lineup\/submit$/,
  // Gwinnett's roster moves that cost no money: send down on an option, call up from the 40-man, add to the 40-man, the
  // injured list and back. DFA, outright, release, waive and the restricted list are never sent (refused below).
  "baseball-roster-move": /^\/baseball\/roster\/move\/(option|26man|40man|il|activate)$/,
  lineup: /^\/nba\/lineup\/submit$/,
  "gleague-bid": /^\/nba\/gleague-fa\/bid$/,
  "two-way": /^\/nba\/player\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/two-way$/,
  // A minimum-contract offer to a free agent's agency (Kyle, Dec 7 2026: "Auto NBA waivers"; docs/PICKUPS.md).
  "fa-offer": /^\/nba\/offers\/submit$/,
  // The owner's waive form: a request to the player's agent (Kyle, Dec 7 2026: the cloud drops G-League players on his
  // Approve). The connector sends it only for an off-cap G-League contract with $0 dead money (`waiveGleaguePlayer`);
  // the commissioner's force-drop (`/nba/player/<id>/drop`) stays refused below.
  "gleague-waive": /^\/nba\/waive$/,
  // Baseball (Gwinnett, AAA): a free-agent bid from the player's page, the major-league form or the spring-training
  // invite (Kyle, Dec 11 2026: "Offseason autopilot", each bid on his Approve; docs/BASEBALL-OFFSEASON-AUTOPILOT.md).
  "baseball-bid": /^\/baseball\/bid$/,
  // The one contract restructure a season, from the player's page (the same card; on his Approve).
  "baseball-restructure": /^\/baseball\/restructure$/,
};

/**
 * Paths that are commissioner-only or irreversible cap moves. Listed so a mistake in a later slice fails
 * loudly here instead of reaching the site. Never extend ALLOWED_WRITE_PATHS with any of these without
 * Kyle's explicit decision in CLAUDE.md.
 */
export const FORBIDDEN_WRITE_PATTERNS: readonly RegExp[] = [
  /^\/admin(\/|$)/i,
  /^\/nba\/player\/[^/]+\/(contract|injury|acquisition|awards?)$/i,
  /^\/nba\/key-dates/i,
  // The G-League page shows Kyle's account the period switch and the pool's remove / restore (commissioner tools), and
  // the player page a force-drop and the G-League / main-roster switches (a call-up: Kyle, Dec 6 2026, none).
  /^\/nba\/gleague-fa\/(toggle|exclude)$/i,
  /^\/nba\/player\/[^/]+\/(drop|g-league|active)$/i,
  // The free-agent race room (a join and a chat every team in the race reads) and anything that changes an offer
  // already made: the pickups send the offer form only (Dec 7 2026).
  /^\/nba\/fa\/[^/]+\/race\/(join|message)$/i,
  /^\/nba\/offers\/[^/]+\/(withdraw|accept|reject|counter|cancel|delete|finalize|implement)$/i,
  // The baseball roster page's moves that cost money or touch the player record (Dec 11 2026): DFA / outright / release,
  // the waive form, the restricted-list request, and the player-record edits Kyle's account is shown.
  /^\/baseball\/roster\/move\/(dfa|waive|restricted|trade-block|update-info|position-swap)$/i,
  // Baseball: extensions (the calculator's offers and the real-life extension) are Kyle's own moves, never the system's.
  /^\/baseball\/(real-life-)?extension(\/|$)/i,
];

export class ForbiddenWriteError extends Error {
  constructor(public readonly url: string) {
    super(`Refusing to POST to ${url}: not an allowed team-owner write path. Commissioner-only controls are never used.`);
    this.name = "ForbiddenWriteError";
  }
}

export class LoginRequiredError extends Error {
  constructor(public readonly url: string) {
    super(`FODS asked for a login at ${url}. Sign in on your own machine; the connector never logs in, and never answers a CAPTCHA or 2FA prompt.`);
    this.name = "LoginRequiredError";
  }
}

/** The path part of an absolute or site-relative FODS url. Throws on another origin. */
export function fodsPath(url: string): string {
  const u = new URL(url, FODS_ORIGIN);
  if (u.origin !== FODS_ORIGIN) throw new ForbiddenWriteError(url);
  return u.pathname;
}

/**
 * The field names each write's own form sends (audit S-07): a POST carrying any other name is refused, so an allowed
 * path can never carry another form's switch (FODS's MiLB signing is `/baseball/bid` with `milb`; never sent). A
 * string is one name; a pattern covers a form's per-player or per-year fields.
 */
export const WRITE_FIELDS: Readonly<Record<FodsWriteKind, ReadonlyArray<string | RegExp>>> = {
  lineup: ["team_id", "date", "slots"],
  "gleague-bid": ["player_id", "team_id", "amount"],
  "two-way": ["value"],
  "fa-offer": ["player_id", "offering_team_id", "exception_used", "years", "starting_salary", "raise_pct", "final_year_option", "notes"],
  "gleague-waive": ["player_id", "notes", /^dm_\d{4}$/],
  "baseball-lineup": ["team_id", "date", /^slot\[[0-9a-f-]{36}\]$/i],
  "baseball-roster-move": ["player_id", "team_id", "duration"],
  "baseball-bid": ["player_id", "years", "aav", "st_invite"],
  "baseball-restructure": ["player_id", "team_id", "from_year", "to_year", "amount"],
};

/** The top-level field names of a POST body (a JSON object's keys, a form's fields); undefined when it is neither. */
export function writeFieldNames(body: unknown): string[] | undefined {
  if (body === undefined || body === null) return [];
  if (typeof body !== "object" || Array.isArray(body)) return undefined;
  return Object.keys(body as Record<string, unknown>);
}

/**
 * Throws unless `url` is one of the allowed team-owner write paths for the writes named (the lineup only, unless the
 * caller names more). Every POST calls this first. A query string or fragment on a write path is refused (no form
 * here needs one; audit S-07), and with `fields` (the body's field names; `guarded` and the cloud browser always give
 * them) every name must belong to the form of the kind whose path matched.
 */
export function assertAllowedWrite(url: string, kinds: readonly FodsWriteKind[] = ["lineup"], fields?: readonly string[] | null): void {
  const u = new URL(url, FODS_ORIGIN);
  if (u.origin !== FODS_ORIGIN) throw new ForbiddenWriteError(url);
  const path = u.pathname;
  if (FORBIDDEN_WRITE_PATTERNS.some((re) => re.test(path))) throw new ForbiddenWriteError(url);
  if (u.search || u.hash) throw new ForbiddenWriteError(url);
  const matched = kinds.filter((k) => WRITE_PATHS[k].test(path));
  if (!matched.length) throw new ForbiddenWriteError(url);
  if (fields === undefined) return;
  // A body that is not a plain set of fields, or a field no matched form has: refused.
  if (fields === null) throw new ForbiddenWriteError(`${url} (the body is not a form's fields)`);
  const known = (name: string) => matched.some((k) => WRITE_FIELDS[k].some((f) => (typeof f === "string" ? f === name : f.test(name))));
  const stray = fields.find((f) => !known(f));
  if (stray !== undefined) throw new ForbiddenWriteError(`${url} (field "${stray.slice(0, 40)}" is not part of that form)`);
}

/** Wrap any browser so its POSTs pass through the write gate. The connector only ever uses a guarded browser. */
export function guarded(browser: FodsBrowser, kinds: readonly FodsWriteKind[] = ["lineup"]): FodsBrowser {
  return {
    get: (url) => browser.get(url),
    postJson: async (url, body) => {
      assertAllowedWrite(url, kinds, writeFieldNames(body) ?? null);
      return browser.postJson(url, body);
    },
    ...(browser.postForm
      ? {
          postForm: async (url: string, fields: Record<string, string>, encoding: "multipart" | "urlencoded") => {
            assertAllowedWrite(url, kinds, writeFieldNames(fields) ?? null);
            return browser.postForm!(url, fields, encoding);
          },
        }
      : {}),
  };
}

/** FODS's own sign-in paths (its page is `/login?next=...`). */
export const SIGN_IN_PATH = /^\/(login|signin|sign-in|auth)(\/|$)/i;

/**
 * A signed-out FODS page: the browser landed on /login, or the page carries a password field and no sign-out link.
 * A signed-in page links to /logout in its header, so a password field on one (a change-password form, say) is not a
 * sign-in page (audit S-06).
 */
export function isSignInPage(page: FetchedPage): boolean {
  const path = (() => {
    try {
      return new URL(page.finalUrl, FODS_ORIGIN).pathname;
    } catch {
      return page.finalUrl;
    }
  })();
  if (SIGN_IN_PATH.test(path)) return true;
  if (!/<input\b[^>]*\btype=["']?password/i.test(page.html)) return false;
  return !/(?:href|action)\s*=\s*["'][^"']*\/(?:logout|signout|sign-out|log-out)\b/i.test(page.html);
}

/**
 * Recorded pages for tests and dry runs: a map of URL -> body (query string included). Every POST is kept,
 * and `onPost` can swap in the page a later GET returns, to play back a successful save.
 */
export class RecordedBrowser implements FodsBrowser {
  readonly posts: Array<{ url: string; body: unknown }> = [];
  private readonly pages = new Map<string, string>();
  constructor(
    pages: Record<string, string> = {},
    private readonly onPost?: (url: string, body: unknown, pages: Map<string, string>) => string | void,
  ) {
    for (const [u, h] of Object.entries(pages)) this.pages.set(u, h);
  }
  set(url: string, html: string): void {
    this.pages.set(url, html);
  }
  async get(url: string): Promise<FetchedPage> {
    const html = this.pages.get(url);
    if (html === undefined) return { html: "", finalUrl: url, status: 404, fetchedAt: new Date() };
    return { html, finalUrl: url, status: 200, fetchedAt: new Date() };
  }
  async postJson(url: string, body: unknown): Promise<FetchedPage> {
    this.posts.push({ url, body });
    const reply = this.onPost?.(url, body, this.pages);
    return { html: reply ?? JSON.stringify({ ok: true }), finalUrl: url, status: 200, fetchedAt: new Date() };
  }
  async postForm(url: string, fields: Record<string, string>, encoding: "multipart" | "urlencoded"): Promise<FetchedPage> {
    this.posts.push({ url, body: { ...fields, encoding } });
    const reply = this.onPost?.(url, fields, this.pages);
    return { html: reply ?? JSON.stringify({ ok: true }), finalUrl: url, status: 200, fetchedAt: new Date() };
  }
}
