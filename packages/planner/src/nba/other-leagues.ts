/**
 * Talk of joining another league (Kyle, Dec 6 2026: "if people talk about joining other leagues let me know it doesnt
 * matter the sport"; "usually in general"): a post in any of the league's channels where someone recruits for, or asks
 * about joining, a league other than this one, any sport, is one push, once per post. Fixed word rules, no fit:
 * - a **recruiting / joining word** ("join", "spot open", "need 2 more owners", "anyone interested", "orphan",
 *   "take over a team", "buy-in"…),
 * - a league named ("league", "pool", "draft", "dynasty"…) or an invite link,
 * - and a sign that it is **another league**: a sport or a site this league is not ("football", "NFL", "Sleeper",
 *   "ESPN"…), a league invite link (Sleeper, ESPN, Yahoo, Fleaflicker, MFL, Fantrax), or "another / other / new /
 *   second / side / a … league".
 * "The league" alone is this one, and "G League" is the NBA's minor league: neither counts. Never a DM (every DM is
 * pushed on its own), the site's feeds, or Kyle's own posts.
 */
import { type TalkPost, type TalkPush, wordsOf } from "./league-talk";

const SKIP_KINDS: ReadonlySet<TalkPost["kind"]> = new Set(["dm", "news", "transaction", "deal"]);

// Whole words only (audit B-49): the text is already space-separated words, and without the boundaries "buy in"
// matched inside "buying", "spot" inside "spotrac", "join" inside "joint" and "invite" inside "invited".
const RECRUIT = new RegExp(
  `\\b(?:${[
    "join(?:s|ed|ing)?",
    "(?:spot|spots|opening|openings|vacancy|vacancies)(?: (?:open|available|left))?",
    "(?:need|needs|needing|looking for|searching for|seeking) (?:\\d+ |one |two |three |a few |a couple (?:of |more )?|(?:a )?handful (?:of |more )?|some |an? )?(?:more )?(?:owner|owners|manager|managers|team|teams|guy|guys|people|person|members?|players?|gms?)",
    "(?:owner|owners|manager|managers) (?:needed|wanted)",
    "(?:anyone|anybody|who s|whos|who) (?:want|wants|interested|down|in|looking)",
    "interested in (?:joining|a|another|playing)",
    "orphan(?:ed)?",
    "take over (?:a|an|my|the|his) team",
    "takeover",
    "sign ?up",
    "buy ?in",
    "entry fee",
    "invite",
    "recruit(?:ing)?",
    "fill(?:ing)? (?:out |up )?(?:the |a |my |our )?(?:league|spot|spots|team|teams)",
  ].join("|")})\\b`,
);
const SPORT = /\b(football|nfl|baseball|mlb|hockey|nhl|soccer|epl|premier league|mls|golf|pga|wnba|ncaa|college football|cfb|college basketball|cbb|march madness|nascar|f1|formula 1|ufc|mma|tennis|cricket|survivor pool|pick em|pickem|best ball|bestball|devy)\b/;
const SITE = /\b(sleeper|espn|yahoo|fleaflicker|mfl|myfantasyleague|cbs sports|underdog|draftkings|fanduel|ottoneu|fantasypros)\b/;
const INVITE_LINK = /(sleeper\.(?:app|com)\/(?:i|invite|leagues?)\b|fantasy\.espn\.com|fantasysports\.yahoo\.com|fleaflicker\.com\/\w+\/leagues|myfantasyleague\.com|fantrax\.com\/(?:newui\/)?(?:fantasy\/)?(?:invite|join))/i;
/** A league of some kind is named: without one (or an invite link), "Kelce joined the football broadcast" is no league. */
const LEAGUE_WORD = /\b(league|leagues|lg|lgs|pool|pools|draft|dynasty|redraft|keeper|best ball|bestball)\b/;
const ANOTHER = /\b(another|other|new|second|2nd|3rd|separate|side|different)( \w+){0,3} (league|leagues|lg|lgs)\b/;
// "a 30 team league" and "my league" are this league's own talk too, so an article or a possessive counts only with a
// recruiting word in the same sentence ("join my league").
const SOME_LEAGUE = /\b(a|an|my|his|her|their)( \w+){0,3} (league|leagues|lg|lgs)\b/;
const gLeagueAside = (words: string) => words.replace(/ g league(s)? /g, " gleague ");
const recruitsForSomeLeague = (text: string) =>
  text.split(/[.!?;\n]+/).some((sentence) => {
    const w = gLeagueAside(wordsOf(sentence));
    return RECRUIT.test(w) && SOME_LEAGUE.test(w);
  });

export interface OtherLeagueTalk {
  /** The other league's sport or site words found, as written in the rules ("football", "sleeper"); may be empty. */
  what: string[];
}

/** Why a post is talk of joining another league; undefined when it is not, or is not read for it. */
export function otherLeagueOf(p: Pick<TalkPost, "kind" | "mine" | "text">): OtherLeagueTalk | undefined {
  if (p.mine || SKIP_KINDS.has(p.kind)) return undefined;
  // "G League" (the NBA's minor league, #gleaguebidding) and "the league" are this league's own talk.
  // A league run in the G League's image is another league, though ("Anyone that joined the g league version … Need a
  // handful of owners yet", #general, Oct 9 2026).
  const raw = wordsOf(p.text);
  const spinOff = / g league (version|format|edition|spin ?off|one|side)\b/.test(raw);
  const w = gLeagueAside(raw);
  if (!RECRUIT.test(w)) return undefined;
  const sports = [...w.matchAll(new RegExp(SPORT.source, "g"))].map((m) => m[1]!);
  const sites = [...w.matchAll(new RegExp(SITE.source, "g"))].map((m) => m[1]!);
  const link = INVITE_LINK.test(p.text);
  if (!link && !spinOff && !LEAGUE_WORD.test(w)) return undefined;
  if (!sports.length && !sites.length && !link && !spinOff && !ANOTHER.test(w) && !recruitsForSomeLeague(p.text)) return undefined;
  return { what: [...new Set([...sports, ...sites])] };
}

const excerpt = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** One push per post about joining another league, newest first as the posts are. */
export function otherLeaguePushes(posts: readonly TalkPost[], ctx: { path?: string } = {}): TalkPush[] {
  const out: TalkPush[] = [];
  for (const p of posts) {
    const o = otherLeagueOf(p);
    if (!o) continue;
    const who = p.teamName ? `${p.author} (${p.teamName})` : p.author;
    const where = `#${p.channel.name ?? "a channel"}`;
    const lines = [
      `"${excerpt(p.text)}" (${who} in ${where})`,
      ...(o.what.length ? [`Looks like: ${o.what.join(", ")}.`] : []),
      ...(p.permalink ? [p.permalink] : []),
      "Nothing is posted: answer them yourself if you want in.",
    ];
    out.push({ postId: p.id, ...(p.teamId ? { teamId: p.teamId } : {}), title: `Another league: ${p.author} in ${where}${o.what.length ? ` (${o.what[0]})` : ""}`, body: lines.join("\n"), path: ctx.path ?? "/l/hawks/league#talk" });
  }
  return out;
}
