/** Name matching with no file reads, so the site can import it (`@fa/players/names`). */

/** Lower-case, no punctuation, no suffixes: "Aaron Jones Sr." and "Tre' Harris" match their other spellings. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/-/g, " ")
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
