/**
 * Strip session material from a saved Yahoo page before it becomes a test fixture.
 *
 * A captured team page (document.documentElement.outerHTML) carries Yahoo's CSRF crumb in the roster
 * form, the same crumb and the signed-in user's identifiers inside inline scripts, and cookie-like
 * values in link query strings. None of it is needed to test the parsers, which read only the roster
 * tables and the form's structure, so the sanitizer:
 *   - blanks the value of every input whose name looks like a token (crumb, wssid, sid, token, csrf, guid), quoted or not;
 *   - blanks token-like parameters (`crumb=`, `wssid=`, `ns_guid=`, `login=`...) wherever they appear: after `?`, `&`,
 *     `&amp;`, `%26`, a quote, a bracket or a space (an inline handler's request body), with `=` or `%3D`;
 *   - empties every <script> body (Yahoo's inline state objects hold the crumb, the user guid and
 *     ad/cookie identifiers; the parsers never read scripts) and every HTML comment (a guid can sit in one);
 *   - empties every <style> body (no parser reads CSS; it is most of a saved page's size);
 *   - blanks `data-crumb` style attributes (any `data-` name with crumb, wssid, token or guid in it, quoted or not) and
 *     the content of a `<meta>` whose name says crumb, token or guid;
 *   - blanks JSON-style `"crumb": "..."` pairs anywhere that survived, also single-quoted, backslash-escaped
 *     (`\"crumb\":\"...\"`) and entity-encoded (`&quot;crumb&quot;:&quot;...&quot;`, an attribute holding JSON).
 * It never touches table markup, form fields other than their token values, or option values.
 * `residualTokens` is the check before a page is written: every rule above, and the saved page's own crumb value
 * anywhere in the output (audit BUG-183).
 */

const TOKEN_NAMES = /^(.*crumb.*|wssid|sid|token|csrf|csrftoken|_token|.*guid|ywa.*|cookie.*)$/i;
/** A parameter carrying a token: its separator, its name, `=` (or `%3D`), its value. */
const TOKEN_PARAMS = /([?&;'"(,\s]|&amp;|%26|%3F)(\.?[\w.-]*(?:crumb|wssid|guid|token|csrf)[\w.-]*|sid|login|\.?done)(=|%3D)([^&"'\s<>;)]+)/gi;
/**
 * A crumb, wssid or csrf parameter glued to whatever precedes it, with no separator the rule above knows: Yahoo's
 * league-notes close link writes `hide[]=tool.4crumb=<value>` (week 13 capture, Dec 6 2026), which TOKEN_PARAMS missed.
 * Its name, `=` (or `%3D`), its value. A blanked parameter (`crumb=` then `&` or a quote) has no value and is left alone.
 */
const CRUMB_ANYWHERE = /([\w.-]*(?:crumb|wssid|csrf)[\w.-]*)(=|%3D)([^&"'\s<>;)]+)/gi;
const TOKEN_ATTRS = /\s(data-[\w-]*(?:crumb|wssid|token|guid)[\w-]*)=("[^"]*"|'[^']*'|[^\s"'>]+)/gi;
/** `"crumb":"…"`, `'crumb':'…'`, `\"crumb\":\"…\"` and `&quot;crumb&quot;:&quot;…&quot;` (or `&#34;`): open, value, close. */
const JSON_PAIRS: readonly RegExp[] = [
  /("(?:crumb|wssid|guid|csrfToken|token)"\s*:\s*")([^"]*)(")/gi,
  /('(?:crumb|wssid|guid|csrfToken|token)'\s*:\s*')([^']*)(')/gi,
  /(\\+"(?:crumb|wssid|guid|csrfToken|token)\\+"\s*:\s*\\+")([^"\\]*)(\\+")/gi,
  /((?:&quot;|&#0*34;|&#x0*22;)(?:crumb|wssid|guid|csrfToken|token)(?:&quot;|&#0*34;|&#x0*22;)\s*:\s*(?:&quot;|&#0*34;|&#x0*22;))([\s\S]*?)(&quot;|&#0*34;|&#x0*22;)/gi,
];
const META_TAGS = /<meta\b[^>]*>/gi;
const COMMENTS = /<!--([\s\S]*?)-->/g;
const SCRIPT_BODIES = /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi;
/** A `<style>` body: no parser reads CSS, and it is most of a saved page (13 of the 17 MB of the pages saved so far; audit H-26). */
const STYLE_BODIES = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** An attribute's value in a tag, quoted or not. */
function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/** The name of a `<meta>` whose name, property or id says it carries a token. */
function tokenMeta(tag: string): string | undefined {
  const n = attr(tag, "name") ?? attr(tag, "property") ?? attr(tag, "id") ?? attr(tag, "itemprop");
  return n && /crumb|token|guid|wssid|csrf/i.test(n) ? n : undefined;
}

export interface SanitizeReport {
  html: string;
  /** What was blanked, as "kind: count". */
  removed: Array<{ kind: string; count: number }>;
}

export interface SanitizeOptions {
  /** Keep <script> bodies (default: emptied). The parsers do not need them. */
  keepScripts?: boolean;
  /** Keep <style> bodies (default: emptied). The parsers do not read CSS. */
  keepStyles?: boolean;
  /** Also blank email addresses in text (the page shows the signed-in user's name, sometimes the email). */
  blankEmails?: boolean;
  /** Literal strings to blank wherever they appear (the signed-in user's display name and login). */
  blankStrings?: string[];
}

/** The signed-in user's login and display name as the page header shows them, so the tool can blank them. */
export function signedInIdentity(html: string): string[] {
  const out = new Set<string>();
  // `&amp;login=` is how a saved page writes it (audit BUG-183).
  for (const m of html.matchAll(/(?:[?&;]|&amp;)login=([^&"'\s<>;]+)/gi)) {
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
    const n = attr(tag, "name");
    if (!n || !TOKEN_NAMES.test(n)) return tag;
    if (!/\svalue=/i.test(tag)) return tag;
    const next = tag.replace(/(\svalue=)(?:"[^"]*"|'[^']*'|[^\s"'>]+)/i, '$1""');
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
  if (!opts.keepStyles) {
    out = out.replace(STYLE_BODIES, (_m, open: string, body: string, close: string) => {
      if (body.trim()) bump("style body");
      return `${open}${close}`;
    });
  }
  out = out.replace(COMMENTS, (m, body: string) => {
    if (!body.trim()) return m;
    bump("comment");
    return "<!---->";
  });
  out = out.replace(META_TAGS, (tag) => {
    const n = tokenMeta(tag);
    if (!n || !attr(tag, "content")) return tag;
    bump(`meta ${n}`);
    return tag.replace(/(\scontent=)(?:"[^"]*"|'[^']*'|[^\s"'>]+)/i, '$1""');
  });
  out = out.replace(TOKEN_ATTRS, (_m, name: string) => {
    bump(`attribute ${name}`);
    return ` ${name}=""`;
  });
  out = out.replace(TOKEN_PARAMS, (_m, sep: string, key: string, eq: string) => {
    bump(`query ${key.replace(/^\./, "").toLowerCase()}`);
    return `${sep}${key}${eq}`;
  });
  out = out.replace(CRUMB_ANYWHERE, (_m, key: string, eq: string) => {
    bump(`query ${key.replace(/^.*?((?:crumb|wssid|csrf)\w*)$/i, "$1").toLowerCase()}`);
    return `${key}${eq}`;
  });
  for (const re of JSON_PAIRS) {
    out = out.replace(re, (_m, open: string, value: string, close: string) => {
      if (value) bump("json pair");
      return `${open}${close}`;
    });
  }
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

/**
 * Token-looking values still present after sanitizing: anything a rule of `sanitizeYahooPage` blanks (a non-empty
 * token input, parameter, data attribute, meta tag or JSON pair, a comment naming a token). With `source`, the page as
 * saved, also the page's own crumb value anywhere in `html`, whatever the markup around it (audit BUG-183).
 */
export function residualTokens(html: string, source?: string): string[] {
  const found: string[] = [];
  for (const tag of html.match(/<input\b[^>]*>/gi) ?? []) {
    const n = attr(tag, "name");
    if (n && TOKEN_NAMES.test(n) && attr(tag, "value")) found.push(`input ${n}`);
  }
  for (const m of html.matchAll(TOKEN_PARAMS)) found.push(`query ${m[2]!.replace(/^\./, "").toLowerCase()}`);
  for (const m of html.matchAll(CRUMB_ANYWHERE)) found.push(`query ${m[1]!.match(/crumb|wssid|csrf/i)![0].toLowerCase()}`);
  for (const m of html.matchAll(TOKEN_ATTRS)) if (unquote(m[2]!)) found.push(`attribute ${m[1]!.toLowerCase()}`);
  for (const tag of html.match(META_TAGS) ?? []) {
    const n = tokenMeta(tag);
    if (n && attr(tag, "content")) found.push(`meta ${n}`);
  }
  for (const re of JSON_PAIRS) for (const m of html.matchAll(re)) if (m[2]) found.push(`json ${m[1]!.match(/crumb|wssid|guid|csrfToken|token/i)![0].toLowerCase()}`);
  for (const m of html.matchAll(COMMENTS)) if (/crumb|guid|token|wssid|csrf/i.test(m[1]!)) found.push("comment naming a token");
  if (source && crumbValues(source).some((v) => html.includes(v))) found.push("crumb value from the saved page");
  return [...new Set(found)];
}

const unquote = (v: string) => v.replace(/^(["'])([\s\S]*)\1$/, "$2");

/**
 * The crumb values a saved page carries (its crumb inputs, parameters, data attributes, meta tags and JSON pairs), as
 * written and decoded: the last check looks for each anywhere in the sanitized page. Values under 6 characters are left
 * out (they would match ordinary text; Yahoo's crumbs are longer).
 */
function crumbValues(source: string): string[] {
  const values = new Set<string>();
  const add = (v: string | undefined) => {
    if (!v) return;
    for (const x of [v, safeDecode(v), v.replace(/&amp;/g, "&")]) if (x.length >= 6) values.add(x);
  };
  for (const tag of source.match(/<input\b[^>]*>/gi) ?? []) if (/crumb/i.test(attr(tag, "name") ?? "")) add(attr(tag, "value"));
  for (const tag of source.match(META_TAGS) ?? []) if (/crumb/i.test(tokenMeta(tag) ?? "")) add(attr(tag, "content"));
  for (const m of source.matchAll(TOKEN_PARAMS)) if (/crumb/i.test(m[2]!)) add(m[4]);
  for (const m of source.matchAll(CRUMB_ANYWHERE)) if (/crumb/i.test(m[1]!)) add(m[3]);
  for (const m of source.matchAll(TOKEN_ATTRS)) if (/crumb/i.test(m[1]!)) add(unquote(m[2]!));
  for (const re of JSON_PAIRS) for (const m of source.matchAll(re)) if (/crumb/i.test(m[1]!)) add(m[2]);
  return [...values];
}

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}
