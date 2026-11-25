/** Name matching with no file reads, so the site can import it (`@fa/players/names`). */

/**
 * Lower-case, no punctuation, no suffixes: "Aaron Jones Sr." and "Tre' Harris" match their other spellings. A suffix is
 * stripped only at the end of the name, so "J.R. Russell" stays "jr russell", not "russell" (audit BUG-219).
 */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/-/g, " ")
    .replace(/\s+(jr|sr|ii|iii|iv|v)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}
