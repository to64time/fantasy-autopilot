#!/usr/bin/env node
// Asks Kyle before a statement that could change the production database (audit S-01; Kyle, Dec 21 2026: "1. yes").
// A PreToolUse hook on Supabase's execute_sql: one read-only statement runs without asking, and so does the daily GM
// session's one hand-off statement (`gmSubmitSql`, checked by shape); everything else is his to allow, each time.
// `.claude/settings.json` has no allow rule for execute_sql any more, so if this hook cannot run, every statement asks.
//
// A read that runs without asking is run as a lookup (Kyle, Dec 21 2026, "do all 4": "a read-only login for lookups
// and a time limit on slow commands"): the hook rewrites it to run inside a read-only transaction, as the read-only
// login `fa_lookup` (migration 0021) once that exists, stopped after 30 seconds. So a statement this guard misjudged
// as a read still cannot change a row, and a runaway lookup cannot hold the database. Only that one statement changes:
// the settings end with its transaction.
import { fileURLToPath } from "node:url";

/** Seconds a lookup may run. The slowest lookup up to Dec 22 2026 took 4.6 s (pg_stat_statements since Oct 19). */
export const LOOKUP_TIMEOUT = "30s";

/**
 * Catalog views and functions that only read (the server's own `pg_` names): a lookup may use these without asking.
 * Any other `pg_` name still asks (pg_terminate_backend, pg_advisory_lock, pg_stat_statements_reset, pg_read_file...).
 */
const READ_CATALOG = [
  "catalog", "roles", "user", "auth_members", "db_role_setting", "database", "namespace", "class", "attribute",
  "attrdef", "type", "enum", "constraint", "index", "indexes", "tables", "views", "matviews", "sequences", "proc",
  "trigger", "policy", "policies", "extension", "available_extensions", "settings", "locks", "description",
  "stat_activity", "stat_statements", "stat_statements_info", "stat_database", "stat_user_tables", "stat_user_indexes",
  "statio_user_tables", "size_pretty", "total_relation_size", "relation_size", "table_size", "indexes_size",
  "database_size", "column_size", "typeof", "get_viewdef", "get_functiondef", "get_constraintdef", "get_indexdef",
  "get_triggerdef", "get_expr", "get_userbyid", "has_role", "postmaster_start_time",
];

/** Words that change something, or run code that can. One of them anywhere outside a quoted text means "ask". */
const WRITES = new RegExp(
  `\\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|call|do|set|reset|refresh|vacuum|analyze|reindex|cluster|lock|comment|notify|listen|unlisten|prepare|execute|deallocate|begin|start|commit|rollback|savepoint|into|import|security|nextval|setval|set_config|dblink\\w*|lo_\\w+|pg_(?!(?:${READ_CATALOG.join("|")})\\b)\\w+)\\b`,
  "i",
);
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

/**
 * A read as a lookup: one implicit transaction (Supabase's query endpoint sends the text as one simple query, so its
 * statements share a transaction, checked Dec 22 2026), read-only from its start, stopped after LOOKUP_TIMEOUT, and
 * switched to `fa_lookup` when that login exists and this one may use it (so the guard works the same before and after
 * migration 0021 is applied). The read goes last, on its own line, as written. Nothing before it returns a row: the
 * endpoint answers with the last result that has rows, so a switch written as a SELECT came back in place of a read
 * that found none (Dec 22 2026); the switch is a DO block, which returns none.
 */
export function lookupSql(query) {
  return [
    "set transaction read only;",
    `set local statement_timeout = '${LOOKUP_TIMEOUT}';`,
    "do $lookup$ begin if exists (select from pg_catalog.pg_roles where rolname = 'fa_lookup' and pg_catalog.pg_has_role(session_user, oid, 'SET')) then perform pg_catalog.set_config('role', 'fa_lookup', true); end if; end $lookup$;",
    query,
  ].join("\n");
}

/** Is this the daily GM session's hand-off, exactly as `gmSubmitSql` (packages/planner/src/nba/gm-session.ts) writes it? */
export function isGmHandOff(query) {
  const parts = query.split("$gm$");
  if (parts.length !== 3) return false;
  const shape = `${parts[0]}$gm$…$gm$${parts[2]}`.replace(/\s+/g, " ").trim();
  return /^with p as \(select \$gm\$…\$gm\$::jsonb as payload\), s as \( insert into snapshots \(id, league_id, source, kind, period_key, fetched_at, sha256, payload\) select gen_random_uuid\(\)::text, 'hawks', 'claude', '[a-z0-9-]+', '\d{4}-\d{2}-\d{2}', now\(\), encode\(sha256\(convert_to\(p\.payload::text, 'UTF8'\)\), 'hex'\), p\.payload from p returning id \) insert into read_requests \(id, league_id, kind, target, requested_by\) select gen_random_uuid\(\)::text, 'hawks', '[a-z0-9-]+', s\.id, 'claude:gm-session' from s returning id as request_id, target as draft_id;$/.test(shape);
}

/**
 * The hook's answer for one statement. `input` is the tool's whole input: a read comes back in `updatedInput` as a
 * lookup (Claude Code replaces the whole input with it, so every other field is kept).
 */
export function decide(query, input = { query }) {
  if (typeof query !== "string") return { permissionDecision: "ask", permissionDecisionReason: "The statement could not be read, so it needs Kyle's OK." };
  if (isRead(query)) {
    const field = typeof input?.query === "string" ? "query" : "sql";
    return {
      permissionDecision: "allow",
      permissionDecisionReason: `A read-only statement (repo rule: reads run without asking), run as a lookup: read-only, as fa_lookup, at most ${LOOKUP_TIMEOUT}.`,
      updatedInput: { ...input, [field]: lookupSql(query) },
    };
  }
  if (isGmHandOff(query)) return { permissionDecision: "allow", permissionDecisionReason: "The daily GM session's hand-off statement; the worker checks its content." };
  return { permissionDecision: "ask", permissionDecisionReason: "This statement can change the live database. Kyle allows each one himself (Dec 21 2026)." };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (input += c));
  process.stdin.on("end", () => {
    let query;
    let toolInput;
    try {
      const call = JSON.parse(input);
      toolInput = call?.tool_input;
      query = toolInput?.query ?? toolInput?.sql;
    } catch {
      query = undefined;
    }
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...decide(query, toolInput ?? { query }) } }));
  });
}
