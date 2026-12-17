/**
 * A player's name by id for a set of trade ideas, from the ideas' own lists (`give` beside `giveNames`, `get` beside
 * `getNames`, built together by the nightly sweep). The app's start page matches Kyle's declined notes with it (audit
 * P-01): the map used to be built from every team's values, which made that page download the whole league map.
 */
export function ideaNames(ideas: ReadonlyArray<{ give: readonly string[]; get: readonly string[]; giveNames?: readonly string[]; getNames?: readonly string[] }>): (id: string) => string | undefined {
  const names = new Map<string, string>();
  for (const i of ideas) {
    i.give.forEach((id, k) => { const n = i.giveNames?.[k]; if (n) names.set(id, n); });
    i.get.forEach((id, k) => { const n = i.getNames?.[k]; if (n) names.set(id, n); });
  }
  return (id) => names.get(id);
}
