#!/usr/bin/env node
// Asks Kyle before a statement that could change the production database (audit S-01; Kyle, Dec 21 2026: "1. yes").
// A PreToolUse hook on Supabase's execute_sql: one read-only statement runs without asking, and so does the daily GM
// session's one hand-off statement (`gmSubmitSql`, checked by shape); everything else is his to allow, each time.
// `.claude/settings.json` has no allow rule for execute_sql any more, so if this hook cannot run, every statement asks.
// It runs before every other Supabase tool too (audit Dec 27 2026, BUG-045; `decideTool`): `apply_migration` is refused
// (schema goes through the repo's migrations and Set up database), a tool that only reads is left to the session's
// usual permissions, and every other one (branches, restore, pause, notebooks, edge functions, secrets) asks.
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

/**
 * Functions that run a query given as text (audit Dec 27 2026, BUG-024): the guard empties quoted text, so the query
 * inside is never seen, and `query_to_xml('select pg_advisory_lock(1)', …)` ran as a read. Each asks.
 */
const RUNS_TEXT = ["query_to_xml\\w*", "query_to_xmlschema", "ts_stat", "ts_rewrite", "crosstab\\w*", "cursor_to_xml\\w*"];

/** Words that change something, or run code that can. One of them anywhere outside a quoted text means "ask". */
const WRITES = new RegExp(
  `\\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|call|do|set|reset|refresh|vacuum|analyze|reindex|cluster|lock|comment|notify|listen|unlisten|prepare|execute|deallocate|begin|start|commit|rollback|abort|savepoint|release|into|import|security|nextval|setval|set_config|dblink\\w*|lo_\\w+|${RUNS_TEXT.join("|")}|pg_(?!(?:${READ_CATALOG.join("|")})\\b)\\w+)\\b`,
  "i",
);
const READ_START = /^(select|with|explain|show|values|table)\b/i;

/**
 * The statement with its comments and quoted texts emptied, so only its own words are left, read the way the server's
 * own lexer reads it: one pass from the left, so a quote mark inside a comment, a dollar tag inside a quoted text or a
 * quote inside a double-quoted name is what the server takes it for (audit S-02: blanking quotes first, then comments,
 * let `select 1 /* ' *\/; commit; delete ...` read as `select 1`). Block comments nest, as in Postgres. A name in double
 * quotes keeps its words (a quoted name can still name a function). `undefined` for anything this cannot read the way
 * the server would, so the caller asks: a backslash anywhere (an `E'\''` escape, or the escapes of a server with
 * `standard_conforming_strings` off), a comment or a quoted name holding a quote mark or a dollar sign, or a text, name
 * or comment that never ends.
 */
export function bare(query) {
  if (query.includes("\\")) return undefined;
  const ident = /[A-Za-z0-9_$\u0080-\uffff]/;
  let out = "";
  let i = 0;
  const n = query.length;
  while (i < n) {
    const c = query[i];
    const d = query[i + 1];
    if (c === "-" && d === "-") {
      // The server ends a `--` comment at a carriage return as well as a newline (audit BUG-024: `--\r` hid a call).
      const nl = /[\n\r]/.exec(query.slice(i));
      const end = nl ? i + nl.index : -1;
      const body = query.slice(i + 2, end === -1 ? n : end);
      if (/['"$]/.test(body)) return undefined;
      out += " ";
      i = end === -1 ? n : end;
    } else if (c === "/" && d === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth) {
        const pair = query.slice(j, j + 2);
        if (pair === "/*" || pair === "*/") {
          depth += pair === "/*" ? 1 : -1;
          j += 2;
        } else j++;
      }
      if (depth || /['"$]/.test(query.slice(i + 2, j - 2))) return undefined;
      out += " ";
      i = j;
    } else if (c === "'") {
      let j = i + 1;
      for (;;) {
        const k = query.indexOf("'", j);
        if (k === -1) return undefined;
        if (query[k + 1] === "'") j = k + 2;
        else {
          j = k + 1;
          break;
        }
      }
      out += "''";
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      let name = "";
      for (;;) {
        const k = query.indexOf('"', j);
        if (k === -1) return undefined;
        name += query.slice(j, k);
        if (query[k + 1] === '"') {
          name += '"';
          j = k + 2;
        } else {
          j = k + 1;
          break;
        }
      }
      if (/['$]/.test(name)) return undefined;
      out += ` ${name} `;
      i = j;
    } else if (c === "$" && !ident.test(out.at(-1) ?? " ")) {
      const tag = /^\$([A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/.exec(query.slice(i));
      if (!tag) {
        out += c; // a parameter ($1) or a stray dollar: left in, and a read never holds one
        i++;
        continue;
      }
      const end = query.indexOf(tag[0], i + tag[0].length);
      if (end === -1) return undefined;
      out += "''";
      i = end + tag[0].length;
    } else {
      out += c;
      i++;
    }
  }
  return out.trim();
}

/**
 * Is this one statement that only reads? Anything unsure is not. A semicolon anywhere in the text but at its very end
 * means "ask", whatever the lexer made of it (audit S-02): the lookup's read-only wrapper lasts one transaction, so the
 * one way out of it is a `commit`, `rollback`, `end` or `abort` after a semicolon, and a single statement has none. An
 * honest lookup with a semicolon inside a quoted text now asks too: the safe direction.
 */
export function isRead(query) {
  if (typeof query !== "string" || query.replace(/;\s*$/, "").includes(";")) return false;
  const b = bare(query);
  if (b === undefined) return false;
  // A Unicode-escaped text or name (`U&"!0070g_…" UESCAPE '!'`) spells a name this guard does not decode (BUG-024).
  if (/u&/i.test(b) || /\buescape\b/i.test(b)) return false;
  const q = b.replace(/;\s*$/, "");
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

/**
 * The two labels the GM session's hand-off writes (`GM_DRAFT_KIND` and `GM_REQUEST_KIND` in
 * packages/planner/src/nba/gm-session.ts; the test checks they still agree), written into the shape below as they are.
 * Pinned (audit S-03): with any label let through, the same statement could plant a record the worker reads as a Slack
 * or FODS read.
 */
export const GM_HAND_OFF_KINDS = { snapshot: "gm-session-draft", request: "gm-session" };

/** Is this the daily GM session's hand-off, exactly as `gmSubmitSql` (packages/planner/src/nba/gm-session.ts) writes it? */
export function isGmHandOff(query) {
  if (typeof query !== "string") return false;
  const parts = query.split("$gm$");
  if (parts.length !== 3) return false;
  const shape = `${parts[0]}$gm$…$gm$${parts[2]}`.replace(/\s+/g, " ").trim();
  return /^with p as \(select \$gm\$…\$gm\$::jsonb as payload\), s as \( insert into snapshots \(id, league_id, source, kind, period_key, fetched_at, sha256, payload\) select gen_random_uuid\(\)::text, 'hawks', 'claude', 'gm-session-draft', '\d{4}-\d{2}-\d{2}', now\(\), encode\(sha256\(convert_to\(p\.payload::text, 'UTF8'\)\), 'hex'\), p\.payload from p returning id \) insert into read_requests \(id, league_id, kind, target, requested_by\) select gen_random_uuid\(\)::text, 'hawks', 'gm-session', s\.id, 'claude:gm-session' from s returning id as request_id, target as draft_id;$/.test(shape);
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

/** Supabase tools that only read: left to the session's usual permissions (no answer from the hook). */
const SUPABASE_READS = /__(?:get|list|search|query)_\w+$|__generate_typescript_types$/;

/**
 * The hook's answer for any Supabase tool (audit BUG-045: only execute_sql had one, so `apply_migration`, a branch
 * merge or reset, a restore or an edge-function deploy could change production with no prompt). `undefined` leaves the
 * call to the session's usual permissions. A call without a tool name is taken for execute_sql, as before.
 */
export function decideTool(toolName, toolInput) {
  const name = typeof toolName === "string" ? toolName : "";
  if (!name || /__execute_sql$/.test(name)) return decide(toolInput?.query ?? toolInput?.sql, toolInput ?? {});
  if (/__apply_migration$/.test(name))
    return {
      permissionDecision: "deny",
      permissionDecisionReason:
        "Schema goes through the repo: edit packages/db/src/schema.ts, `pnpm --filter @fa/db generate`, merge, then Set up database on Kyle's OK (CLAUDE.md → Commands). A migration applied here is missing from drizzle's journal.",
    };
  if (SUPABASE_READS.test(name)) return undefined;
  return { permissionDecision: "ask", permissionDecisionReason: "This Supabase tool can change the live project. Kyle allows each call himself (Dec 21 2026)." };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (input += c));
  process.stdin.on("end", () => {
    let toolName;
    let toolInput;
    try {
      const call = JSON.parse(input);
      toolName = call?.tool_name;
      toolInput = call?.tool_input;
    } catch {
      toolInput = undefined;
    }
    // Unreadable input is answered as an execute_sql call with no statement: "ask".
    const answer = decideTool(toolName, toolInput);
    if (answer) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...answer } }));
  });
}
