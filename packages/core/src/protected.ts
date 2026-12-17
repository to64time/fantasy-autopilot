/**
 * The one matcher for "is this a player Kyle protects" (audit H-17, B-17): the Hawks' untouchable list
 * (`front-office.json` `trades.untouchable`, `autopilot.json` `limits.untouchable`) and Gwinnett's kept and core names
 * (`offseason-2027.json` `trades.realism.keep`, `deadline-2027.json` `core.named`). The brainstorm, the counter reply,
 * the dynasty plan, `@fa/autopilot` decide, the pickups, the GM session's checks and the baseball trade agent all ask
 * here, so a name spelled another way on Fantrax, FODS or in a config file is protected the same everywhere.
 *
 * A name matches a listed one when, after case, accents, punctuation and a suffix (Jr., Sr., II, III, IV, V) are set
 * aside: the two are the same; or the listed entry is one word and is the name's last name; or the last names are the
 * same and the first names are the same or one is the other's initial ("D. Peterson" and "Darryn Peterson"). When that
 * is ambiguous (two players an initial could mean) both are protected: a wrong hit only refuses a move, which shows in
 * the journal; a miss could offer the player.
 */

const SUFFIXES: ReadonlySet<string> = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

/** The words of a name: lower case, no accents, no punctuation, no suffix. "Jaren Jackson Jr." gives ["jaren", "jackson"]. */
export function protectedNameWords(name: string): string[] {
  const words = name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  // A suffix is only ever after the name: "V Smith" keeps its first word.
  while (words.length > 1 && SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words;
}

/** A name's key for comparing two spellings of one player ("jaren jackson"). */
export const protectedNameKey = (name: string): string => protectedNameWords(name).join(" ");

/** A name's last name, the suffix set aside ("jackson" for "Jaren Jackson Jr."). */
export const protectedLastName = (name: string): string => protectedNameWords(name).at(-1) ?? "";

/** Whether `name` is the player a list entry names (see the module's header). */
export function matchesProtected(name: string, entry: string): boolean {
  const n = protectedNameWords(name);
  const e = protectedNameWords(entry);
  if (!n.length || !e.length) return false;
  if (n.join(" ") === e.join(" ")) return true;
  if (n.at(-1) !== e.at(-1)) return false;
  // A listed last name alone covers every player with it; a bare last name could be the listed player.
  if (e.length === 1 || n.length === 1) return true;
  const a = n[0]!;
  const b = e[0]!;
  return a === b || (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));
}

/** Whether a player is on a protected list. */
export function isProtectedPlayer(name: string, list: readonly string[]): boolean {
  return list.some((e) => matchesProtected(name, e));
}

/** The first of `names` on a protected list, as it was written. */
export function protectedAmong(names: readonly string[], list: readonly string[]): string | undefined {
  return names.find((n) => isProtectedPlayer(n, list));
}

/**
 * The listed entry a free text names (a message someone drafted): its last name stands in the text as a word. Broad on
 * purpose (another player with that last name hits too): the caller refuses the text and Kyle writes it himself.
 */
export function protectedNamedIn(text: string, list: readonly string[]): string | undefined {
  // A possessive ("Peterson's deal") is still his name.
  const words = new Set(protectedNameWords(text.replace(/['’‘`]s?(?![a-z])/gi, " ")));
  return list.find((e) => {
    const last = protectedLastName(e);
    return !!last && words.has(last);
  });
}
