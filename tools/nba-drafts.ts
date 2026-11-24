/**
 * The real NBA drafts from Wikipedia ("<year> NBA draft", CC BY-SA 4.0) into the committed file the dynasty code reads
 * (docs/NBA-DATA-SOURCES.md → Drafts). sportsdataverse's `espn_nba_draft` files hold ESPN's pre-draft prospect order,
 * not the picks (found Nov 22 2026), so this file replaces them.
 *   pnpm nba:drafts [--from 2003] [--to 2026] [--out fixtures/ingest/nba/drafts-wikipedia.csv] [--check]
 * One MediaWiki API request for every year (up to 50 titles), each page's revision id written beside its picks. A
 * draft that fails its checks (picks 1…n once each, 54-60 picks, 27-30 firsts) stops the run and nothing is written.
 * `--check` reads and checks without writing. `--names` (fixtures/ingest/nba/drafts-espn-names.csv) gives ESPN's
 * spelling for the picks its box scores spell apart, so the studies and the live values match them to their games.
 * Run it in a session after each June draft; never from a cloud job.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DRAFT_CSV_COLUMNS, type WikiDraftPick, applyEspnNames, draftProblems, parseCsv, parseWikipediaDraft } from "@fa/ingest";
import { latestDraftYear } from "./lib/cli-args";

const { values } = parseArgs({
  options: {
    from: { type: "string", default: "2003" },
    // This year's draft from June on (audit BUG-230: it was only from July, so the run right after the June draft missed it).
    to: { type: "string", default: String(latestDraftYear()) },
    out: { type: "string", default: "fixtures/ingest/nba/drafts-wikipedia.csv" },
    names: { type: "string", default: "fixtures/ingest/nba/drafts-espn-names.csv" },
    check: { type: "boolean", default: false },
  },
});
const from = Number(values.from);
const to = Number(values.to);
if (!(from >= 1947 && to >= from && to - from < 50)) throw new Error(`--from ${values.from} --to ${values.to}: at most 50 drafts`);

// A generic client name: Wikimedia asks for a descriptive User-Agent; no personal contact goes out (CLAUDE.md).
const UA = "fantasy-autopilot-draft-tool/1.0 (personal research)";
const titles = Array.from({ length: to - from + 1 }, (_, i) => `${from + i} NBA draft`);
const url = new URL("https://en.wikipedia.org/w/api.php");
for (const [k, v] of Object.entries({ action: "query", prop: "revisions", rvprop: "ids|timestamp|content", rvslots: "main", format: "json", formatversion: "2", titles: titles.join("|") })) url.searchParams.set(k, v);
const res = await fetch(url, { headers: { "User-Agent": UA } });
if (!res.ok) throw new Error(`Wikipedia API: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
const body = (await res.json()) as { query?: { pages: { title: string; missing?: boolean; revisions?: { revid: number; timestamp: string; slots: { main: { content: string } } }[] }[] } };
const pages = body.query?.pages ?? [];

const rows: (WikiDraftPick & { revid: number })[] = [];
const problems: string[] = [];
for (const title of titles) {
  const page = pages.find((p) => p.title === title);
  const rev = page?.revisions?.[0];
  if (!rev) {
    problems.push(`${title}: no page`);
    continue;
  }
  const year = Number(title.slice(0, 4));
  try {
    const picks = parseWikipediaDraft(rev.slots.main.content, year);
    problems.push(...draftProblems(picks, year));
    rows.push(...picks.map((p) => ({ ...p, revid: rev.revid })));
    console.log(`${year}: ${picks.length} picks (${picks.filter((p) => p.round === 1).length} firsts), revision ${rev.revid} of ${rev.timestamp}`);
  } catch (e) {
    problems.push((e as Error).message);
  }
}
if (problems.length) {
  console.error(`Not written; ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
  process.exit(1);
}

// ESPN's spelling where the box scores spell a pick apart (the hand list; a stale row stops the run).
const named = applyEspnNames(
  rows,
  parseCsv(readFileSync(values.names!, "utf8")).map((r) => ({ season: Number(r.season), overall: Number(r.overall_pick), wikipediaName: r.wikipedia_name ?? "", espnName: r.espn_name ?? "" })),
);
const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = [DRAFT_CSV_COLUMNS.join(","), ...named.map((r) => [r.draft, r.round, r.overall, r.name, r.team, r.revid, r.wikipediaName].map(cell).join(","))].join("\n") + "\n";
if (values.check) console.log(`${rows.length} picks checked (--check: nothing written)`);
else {
  writeFileSync(values.out!, csv);
  console.log(`${rows.length} picks, drafts ${from}-${to} → ${values.out}`);
}
