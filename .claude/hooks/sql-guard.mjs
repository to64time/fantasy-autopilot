#!/usr/bin/env node
// Asks Kyle before a statement that could change the production database (audit S-01; Kyle, Dec 21 2026: "1. yes").
// A PreToolUse hook on Supabase's execute_sql: one read-only statement runs without asking, and so does the daily GM
// session's one hand-off statement (`gmSubmitSql`, checked by shape); everything else is his to allow, each time.
// `.claude/settings.json` has no allow rule for execute_sql any more, so if this hook cannot run, every statement asks.
import { fileURLToPath } from "node:url";

/** Words that change something, or run code that can. One of them anywhere outside a quoted text means "ask". */
const WRITES =
  /\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|call|do|set|reset|refresh|vacuum|analyze|reindex|cluster|lock|comment|notify|listen|unlisten|prepare|execute|deallocate|begin|start|commit|rollback|savepoint|into|import|security|nextval|setval|set_config|dblink\w*|lo_\w+|pg_(?!catalog\b)\w+)\b/i;
const READ_START = /^(select|with|explain|show|values|table)\b/i;

/** The statement with its comments, quoted texts and dollar-quoted bodies emptied, so only its own words are left. */
export function bare(query) {
  return query
    .replace(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .trim();
}

/** Is this one statement that only reads? Anything unsure is not. */
export function isRead(query) {
  const q = bare(query).replace(/;\s*$/, "");
  if (!q || q.includes(";") || q.includes("$")) return false;
  return READ_START.test(q) && !WRITES.test(q);
}

/** Is this the daily GM session's hand-off, exactly as `gmSubmitSql` (packages/planner/src/nba/gm-session.ts) writes it? */
export function isGmHandOff(query) {
  const parts = query.split("$gm$");
  if (parts.length !== 3) return false;
  const shape = `${parts[0]}$gm$…$gm$${parts[2]}`.replace(/\s+/g, " ").trim();
  return /^with p as \(select \$gm\$…\$gm\$::jsonb as payload\), s as \( insert into snapshots \(id, league_id, source, kind, period_key, fetched_at, sha256, payload\) select gen_random_uuid\(\)::text, 'hawks', 'claude', '[a-z0-9-]+', '\d{4}-\d{2}-\d{2}', now\(\), encode\(sha256\(convert_to\(p\.payload::text, 'UTF8'\)\), 'hex'\), p\.payload from p returning id \) insert into read_requests \(id, league_id, kind, target, requested_by\) select gen_random_uuid\(\)::text, 'hawks', '[a-z0-9-]+', s\.id, 'claude:gm-session' from s returning id as request_id, target as draft_id;$/.test(shape);
}

/** The hook's answer for one statement. */
export function decide(query) {
  if (typeof query !== "string") return { permissionDecision: "ask", permissionDecisionReason: "The statement could not be read, so it needs Kyle's OK." };
  if (isRead(query)) return { permissionDecision: "allow", permissionDecisionReason: "A read-only statement (repo rule: reads run without asking)." };
  if (isGmHandOff(query)) return { permissionDecision: "allow", permissionDecisionReason: "The daily GM session's hand-off statement; the worker checks its content." };
  return { permissionDecision: "ask", permissionDecisionReason: "This statement can change the live database. Kyle allows each one himself (Dec 21 2026)." };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (input += c));
  process.stdin.on("end", () => {
    let query;
    try {
      const call = JSON.parse(input);
      query = call?.tool_input?.query ?? call?.tool_input?.sql;
    } catch {
      query = undefined;
    }
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...decide(query) } }));
  });
}
