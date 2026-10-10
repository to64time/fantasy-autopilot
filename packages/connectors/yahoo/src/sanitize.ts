/**
 * Strip session material from a saved Yahoo page before it becomes a test fixture.
 *
 * A captured team page (document.documentElement.outerHTML) carries Yahoo's CSRF crumb in the roster
 * form, the same crumb and the signed-in user's identifiers inside inline scripts, and cookie-like
 * values in link query strings. None of it is needed to test the parsers, which read only the roster
 * tables and the form's structure, so the sanitizer:
 *   - blanks the value of every input whose name looks like a token (crumb, wssid, sid, token, csrf, guid);
 *   - blanks `crumb=` and `wssid=` query parameters wherever they appear;
 *   - empties every <script> body (Yahoo's inline state objects hold the crumb, the user guid and
 *     ad/cookie identifiers; the parsers never read scripts);
 *   - blanks `data-crumb` style attributes;
 *   - blanks JSON-style `"crumb": "..."` pairs anywhere that survived.
 * It never touches table markup, form fields other than their token values, or option values.
 */

const TOKEN_NAMES = /^(.*crumb.*|wssid|sid|token|csrf|csrftoken|_token|guid|ywa.*|cookie.*)$/i;
const TOKEN_PARAMS = /([?&;]|&amp;)(\.?crumb|\.?wssid|sid|token|login|\.?done)=([^&"'\s<>;]+)/gi;
const TOKEN_ATTRS = /\s(data-crumb|data-wssid|data-token|data-guid)=("[^"]*"|'[^']*')/gi;
const JSON_PAIRS = /("(?:crumb|wssid|guid|csrfToken|token)"\s*:\s*")([^"]*)(")/g;
const SCRIPT_BODIES = /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export interface SanitizeReport {
  html: string;
  /** What was blanked, as "kind: count". */
  removed: Array<{ kind: string; count: number }>;
}

export interface SanitizeOptions {
  /** Keep <script> bodies (default: emptied). The parsers do not need them. */
  keepScripts?: boolean;
  /** Also blank email addresses in text (the page shows the signed-in user's name, sometimes the email). */
  blankEmails?: boolean;
  /** Literal strings to blank wherever they appear (the signed-in user's display name and login). */
  blankStrings?: string[];
}

/** The signed-in user's login and display name as the page header shows them, so the tool can blank them. */
export function signedInIdentity(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/[?&](?:&amp;)?login=([^&"'\s<>;]+)/gi)) {
    const login = decodeURIComponent(m[1]!);
    out.add(login);
    const at = login.indexOf("@");
    if (at > 0) out.add(login.slice(0, at));
  }
  for (const m of html.matchAll(/aria-label="([^"@]{2,60}?)\s+[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"/g)) out.add(m[1]!.trim());
  return [...out].filter((s) => s.length >= 3);
}

function inputsWithTokenNames(html: string, counts: Map<string, number>): string {
  return html.replace(/<input\b[^>]*>/gi, (tag) => {
    const name = tag.match(/\sname=(?:"([^"]*)"|'([^']*)')/i);
    const n = name?.[1] ?? name?.[2];
    if (!n || !TOKEN_NAMES.test(n)) return tag;
    if (!/\svalue=/i.test(tag)) return tag;
    const next = tag.replace(/(\svalue=)(?:"[^"]*"|'[^']*')/i, '$1""');
    if (next !== tag) counts.set(`input ${n}`, (counts.get(`input ${n}`) ?? 0) + 1);
    return next;
  });
}

export function sanitizeYahooPage(html: string, opts: SanitizeOptions = {}): SanitizeReport {
  const counts = new Map<string, number>();
  const bump = (kind: string) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  let out = inputsWithTokenNames(html, counts);
  if (!opts.keepScripts) {
    out = out.replace(SCRIPT_BODIES, (_m, open: string, body: string, close: string) => {
      if (body.trim()) bump("script body");
      return `${open}${close}`;
    });
  }
  out = out.replace(TOKEN_PARAMS, (_m, sep: string, key: string) => {
    bump(`query ${key.toLowerCase()}`);
    return `${sep}${key}=`;
  });
  out = out.replace(TOKEN_ATTRS, (_m, attr: string) => {
    bump(`attribute ${attr}`);
    return ` ${attr}=""`;
  });
  out = out.replace(JSON_PAIRS, (_m, open: string, value: string, close: string) => {
    if (value) bump("json pair");
    return `${open}${close}`;
  });
  if (opts.blankEmails) {
    out = out.replace(EMAIL, () => {
      bump("email");
      return "user@example.invalid";
    });
  }
  for (const literal of opts.blankStrings ?? []) {
    if (!literal) continue;
    const whole = new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
    out = out.replace(whole, () => {
      bump(`literal ${literal.length} chars`);
      return "user";
    });
    // The account header splits the display name into one element per word, next to the (blanked) email.
    for (const word of literal.split(/\s+/).filter((w) => w.length >= 2)) {
      const esc = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`\\b${esc}\\b(?=[\\s\\S]{0,300}?user@example\\.invalid)`, "g"), () => {
        bump("name word");
        return "user";
      });
    }
  }
  // Profile links carry the account's handle and Yahoo user guid; neither is needed by the parsers.
  const LINKS: Array<[RegExp, string]> = [
    [/(profiles\.sports\.yahoo\.com\/profile\/)[^"'?/]+/g, "profile handle"],
    [/(\/user\/)[A-Z0-9]{16,}(?=[/?"'])/g, "user guid"],
  ];
  const guids = new Set([...out.matchAll(/\/user\/([A-Z0-9]{16,})(?=[/?"'])/g)].map((m) => m[1]!));
  for (const [re, kind] of LINKS) {
    out = out.replace(re, (_m, pre: string) => {
      bump(kind);
      return `${pre}user`;
    });
  }
  for (const g of guids) {
    out = out.replace(new RegExp(g, "g"), () => {
      bump("user guid");
      return "USERGUID";
    });
  }
  return { html: out, removed: [...counts].map(([kind, count]) => ({ kind, count })) };
}

/** Token-looking values still present after sanitizing (a non-empty crumb input or crumb= param). */
export function residualTokens(html: string): string[] {
  const found: string[] = [];
  for (const tag of html.match(/<input\b[^>]*>/gi) ?? []) {
    const name = tag.match(/\sname=(?:"([^"]*)"|'([^']*)')/i);
    const n = name?.[1] ?? name?.[2];
    const value = tag.match(/\svalue=(?:"([^"]*)"|'([^']*)')/i);
    const v = value?.[1] ?? value?.[2];
    if (n && TOKEN_NAMES.test(n) && v) found.push(`input ${n}`);
  }
  const params = html.match(/[?&;.](crumb|wssid|login)=[^&"'\s<>;]+/gi) ?? [];
  for (const p of params) found.push(`query ${p.slice(1).split("=")[0]!.toLowerCase()}`);
  for (const m of html.matchAll(/name="[^"]*crumb[^"]*"[^>]*value="([^"]+)"/gi)) if (m[1]) found.push("input crumb-like");
  for (const m of html.matchAll(JSON_PAIRS)) if (m[2]) found.push(`json ${m[1]!.split('"')[1]}`);
  return [...new Set(found)];
}
