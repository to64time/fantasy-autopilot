/**
 * Trade grading from local files (same inputs as plan:week). Nothing is sent anywhere.
 *   pnpm trade grade --week 6 --team 3 --give "Jacoby Brissett" --get "Some Receiver"
 *   pnpm trade ideas --week 6 [--limit 10] [--through 17] [--market fixtures/hypeseason/yahoo/market-w05.psv]
 *   pnpm trade ros --week 6 [--team 3]          (rest-of-season values for a roster, mine by default)
 * Names are matched on the imported rosters (case-insensitive) or given as canonical ids. With --market
 * (ATMFL's psv of Yahoo's ranks) the ideas carry market values, P(accept) and tags and are ordered by gain × P(accept).
 */
import { parseArgs } from "node:util";
import { describeOffer, gradeOffer, playoffOdds, restOfSeason, tradeIdeas } from "@fa/planner";
import { localPlanInput, resolveNames } from "./lib/local-plan-input";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    week: { type: "string" },
    season: { type: "string", default: "2026" },
    roster: { type: "string", default: "fixtures/hypeseason/scrape-2026-w05.txt" },
    raw: { type: "string", default: "./data/raw" },
    now: { type: "string" },
    team: { type: "string" },
    me: { type: "string", default: "6" },
    give: { type: "string" },
    get: { type: "string" },
    through: { type: "string" },
    limit: { type: "string", default: "10" },
    json: { type: "boolean", default: false },
    market: { type: "string" },
    "no-playoffs": { type: "boolean", default: false },
  },
});
const cmd = positionals[0];
const week = Number(values.week);
if (!week || (cmd !== "grade" && cmd !== "ideas" && cmd !== "ros")) throw new Error("usage: pnpm trade grade|ideas|ros --week N ...");
const input = localPlanInput({ season: Number(values.season), week, roster: values.roster!, raw: values.raw!, team: Number(values.me), now: values.now ? new Date(values.now) : undefined, market: values.market });
const throughWeek = values.through ? Number(values.through) : undefined;
// Playoff weeks weighted by my chance of playing them (needs the league schedule); --through or --no-playoffs turns it off.
const playoffs = !values["no-playoffs"] && !throughWeek && input.schedule && Object.keys(input.schedule).length ? playoffOdds(input, { schedule: input.schedule, standings: input.standings, draws: 3000 }) : undefined;
if (playoffs && !values.json) console.log(`Playoff weeks weighted: ${playoffs.playoffWeeks.map((w, i) => `wk${w} ×${(playoffs.mine.playing[i] ?? 0).toFixed(2)}`).join(", ")} (playoff odds ${(100 * playoffs.mine.playoff).toFixed(0)}%)`);
if (cmd === "grade") {
  const team = Number(values.team);
  if (!team) throw new Error("--team is required");
  const theirs = input.rosters.get(team) ?? [];
  const mine = input.rosters.get(input.myTeam) ?? [];
  const g = gradeOffer(input, { team, give: resolveNames(values.give, mine), get: resolveNames(values.get, theirs) }, { throughWeek, playoffs });
  if (values.json) console.log(JSON.stringify(g, null, 1));
  else {
    console.log(describeOffer(g));
    for (const n of g.notes) console.log(`  ${n}`);
  }
} else if (cmd === "ros") {
  const team = values.team ? Number(values.team) : input.myTeam;
  const ros = restOfSeason(input, { throughWeek, playoffs });
  const roster = input.rosters.get(team) ?? [];
  const rows = roster.map((p) => ({ p, v: ros.players.get(p.id)! })).sort((a, b) => b.v.total - a.v.total);
  if (values.json) console.log(JSON.stringify({ weeks: ros.weeks, players: rows.map((r) => ({ id: r.p.id, slot: r.p.slot, ...r.v })) }, null, 1));
  else {
    console.log(`Team ${team}, weeks ${ros.weeks[0]}-${ros.weeks[ros.weeks.length - 1]}: rest-of-season expected points`);
    for (const r of rows) console.log(`  ${r.p.slot.padEnd(4)} ${r.p.position.padEnd(4)} ${r.p.name.padEnd(24)} total ${r.v.total.toFixed(1).padStart(6)}  ${r.v.weekly.map((x) => x.toFixed(0).padStart(3)).join(" ")}`);
    for (const n of ros.notes) console.log(`  ${n}`);
  }
} else {
  const r = tradeIdeas(input, { throughWeek, playoffs, limit: Number(values.limit) });
  if (values.json) console.log(JSON.stringify(r, null, 1));
  else {
    console.log(`Trade ideas, weeks ${r.weeks[0]}-${r.weeks[r.weeks.length - 1]} (one-for-one and two-for-one, helps me by 1.5+/week, does not hurt them):`);
    for (const i of r.ideas) console.log(`  team ${i.team}: give ${i.giveNames.join(" + ")} for ${i.getNames.join(" + ")}${i.shape === "2-for-1" ? " (2-for-1)" : ""}  me ${i.grade.mine.perWeek >= 0 ? "+" : ""}${i.grade.mine.perWeek.toFixed(1)}/wk, them ${i.grade.theirs.perWeek >= 0 ? "+" : ""}${i.grade.theirs.perWeek.toFixed(1)}/wk${i.acceptance ? `  market ${i.acceptance.marketGive.toFixed(1)} for ${i.acceptance.marketGet.toFixed(1)}, P(accept) ${(100 * i.acceptance.pAccept).toFixed(0)}%, ev ${i.acceptance.ev.toFixed(2)}${i.tags?.length ? ` [${i.tags.join(", ")}]` : ""}` : ""}`);
    if (!r.ideas.length) console.log("  none clear the bar");
    for (const n of r.notes) console.log(`  ${n}`);
  }
}
