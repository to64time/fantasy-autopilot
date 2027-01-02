import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GM_DRAFT_KIND, GM_REQUEST_KIND, gmSubmitSql, type GmSession } from "../src/nba/gm-session";
// The repo's hook on Supabase's execute_sql (audit S-01): plain JavaScript, so Claude Code can run it with no build.
// @ts-expect-error no types for the hook file
import { GM_HAND_OFF_KINDS, LOOKUP_TIMEOUT, bare, decide, decideTool, isGmHandOff, isRead, lookupSql } from "../../../.claude/hooks/sql-guard.mjs";

const ask = (q: string) => expect(decide(q).permissionDecision, q).toBe("ask");
const allow = (q: string) => expect(decide(q).permissionDecision, q).toBe("allow");

describe("the SQL guard (Kyle, Dec 21 2026: ask before a command on the live database)", () => {
  it("lets one read-only statement run", () => {
    allow("select 1");
    allow("SELECT id, status, updated_at FROM actions WHERE league_id = 'hawks' ORDER BY created_at DESC LIMIT 20;");
    allow("with a as (select * from snapshots where kind = 'update me, drop table x') select count(*) from a");
    allow("explain select * from actions -- delete nothing\n");
    allow("select note from action_events where note like '%insert%'");
  });
  it("asks for anything that can change the database", () => {
    ask("update actions set status = 'submitted' where id = 'x'");
    ask("insert into read_requests (id) values ('x')");
    ask("delete from actions");
    ask("select 1; update actions set status = 'submitted'");
    ask("with x as (update actions set status = 'submitted' returning id) select * from x");
    ask("select * into t2 from actions");
    ask("select set_config('role', 'postgres', false)");
    ask("select pg_terminate_backend(1)");
    ask("select nextval('s')");
    ask("explain analyze delete from actions");
    ask("do $$ begin delete from actions; end $$");
    ask("alter table actions disable trigger all");
    ask("truncate snapshots");
    ask("");
    expect(decide(undefined as unknown as string).permissionDecision).toBe("ask");
  });
  it("reads the text the way the server does: a quote in a comment, an escape or a quoted name hides nothing (audit S-02)", () => {
    // Each was answered "allow" before (re-run Dec 23 2026): the old blanking took a stretch of real commands for quoted
    // text, and the `commit` (or `rollback`, `end`) after it left the read-only wrapper, so what followed ran as the full
    // login with no prompt.
    const hidden = [
      "select 1 /* ' */; commit; delete from actions where id = 'x'; select 1 /* ' */",
      "select 1 -- '\n; commit; update settings set x = 1; select 1 -- '",
      "select E'\\''; commit; delete from actions; select 'x'",
      "select 1 as \"'\"; commit; delete from actions; select 1 as \"'\"",
      "select 1 /* ' */; rollback; delete from actions where id = 'x'; select 1 /* ' */",
      "select 1 /* ' */; end; delete from actions where id = 'x'; select 1 /* ' */",
      "select '$a$', 1; commit; delete from actions; select '$a$'",
      // One statement, a function hidden the same ways.
      "select '$a$', pg_terminate_backend(1), '$a$'",
      "select 1 /* ' */, pg_terminate_backend(1) /* ' */",
      "select 1 -- '\n, pg_terminate_backend(1) -- '",
      "select 1 as \"pg_terminate_backend\"(1)",
      "select \"pg_terminate_backend\"(1)",
      "select 1 /* /* nested */ , pg_terminate_backend(1) */",
    ];
    for (const q of hidden.slice(0, -1)) ask(q);
    // A nested comment hides it from the server too, so that one is a harmless read.
    allow(hidden.at(-1)!);
    // A semicolon anywhere but at the end asks, whatever the quotes around it: a single statement has none.
    ask("select 'a;b'");
    ask("select 1; -- the end");
    ask("select 1;;");
    allow("select 1;");
    allow("select 1 ;  \n");
    // Texts the server reads the same way are still plain reads.
    allow("select 'it''s', \"Team\" from \"leagues\" -- newest\n");
    allow("select $q$ no semicolon, a quote ' and -- here $q$");
    expect(bare("select 'x' /* a /* b */ c */ , 1")).toBe("select ''   , 1");
    // Anything the guard cannot read like the server asks: a backslash, an unclosed text, a quote in a comment.
    ask("select 'a\\b'");
    ask("select 'unclosed");
    ask("select 1 /* never closed");
    ask("select 1 -- Kyle's note");
    expect(bare("select 'unclosed")).toBeUndefined();
  });
  it("sees a call behind a carriage-return comment, a Unicode-escaped name or a query given as text (audit Dec 27 2026, BUG-024)", () => {
    // Each was answered "allow" before, and Postgres ran the call it hid.
    ask("select 1 --\r, pg_terminate_backend(1234)");
    ask("select 1 --\r, set_config(chr(114) || chr(111) || chr(108) || chr(101), chr(110), false)");
    ask("select U&\"!0070g_terminate_backend\" UESCAPE '!' (1234)");
    ask("select U&\"s!0065t_config\" UESCAPE '!' ('application_name', 'x', false)");
    ask("select u&'\\0041'");
    ask("select query_to_xml('select pg_advisory_lock(777)', true, true, '')");
    ask("select query_to_xmlschema('select 1', true, true, '')");
    ask("select query_to_xml_and_xmlschema('select 1', true, true, '')");
    ask("select * from ts_stat('select to_tsvector(set_config(''application_name'',''x'',false))')");
    ask("select ts_rewrite('a & b'::tsquery, 'select t, s from aliases')");
    ask("select * from crosstab('select 1, 2, 3') as t(a int, b int)");
    // A comment that ends at a newline, and a carriage return in an honest lookup, are still reads.
    allow("select id -- the newest\r\nfrom actions");
    allow("select id from actions -- newest first\n order by created_at desc");
  });
  it("guards every Supabase tool: a migration is refused, a read left alone, every other change asks (audit Dec 27 2026, BUG-045)", () => {
    const settings = JSON.parse(readFileSync(new URL("../../../.claude/settings.json", import.meta.url), "utf8")) as { hooks: { PreToolUse: Array<{ matcher: string }> } };
    const matcher = new RegExp(`^(?:${settings.hooks.PreToolUse[0]!.matcher})$`);
    for (const tool of ["mcp__Supabase__execute_sql", "mcp__Supabase__apply_migration", "mcp__Supabase__reset_branch", "mcp__supabase__restore_project"]) expect(matcher.test(tool), tool).toBe(true);
    expect(matcher.test("mcp__Slack__slack_send_message")).toBe(false);
    expect(decideTool("mcp__Supabase__apply_migration", { name: "x", query: "select 1" })).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("Set up database") });
    for (const tool of ["merge_branch", "reset_branch", "rebase_branch", "restore_project", "pause_project", "deploy_edge_function", "create_edge_function_secret", "run_notebook", "create_branch", "delete_branch"])
      expect(decideTool(`mcp__Supabase__${tool}`, {})?.permissionDecision, tool).toBe("ask");
    for (const tool of ["list_tables", "list_migrations", "get_advisors", "search_docs", "query_logs", "generate_typescript_types"]) expect(decideTool(`mcp__Supabase__${tool}`, {}), tool).toBeUndefined();
    // execute_sql keeps its own answers, and a call with no tool name is read as one.
    expect(decideTool("mcp__Supabase__execute_sql", { project_id: "p", query: "select 1" })).toMatchObject({ permissionDecision: "allow", updatedInput: { project_id: "p" } });
    expect(decideTool("mcp__Supabase__execute_sql", { query: "delete from actions" })?.permissionDecision).toBe("ask");
    expect(decideTool(undefined, undefined)?.permissionDecision).toBe("ask");
  });
  it("runs a read as a lookup: read-only, as fa_lookup, time-limited, every other field of the call kept", () => {
    const read = "select id, status from actions where league_id = 'hawks' -- newest first\norder by created_at desc limit 5";
    const out = decide(read, { project_id: "jzjfpebcgstditmvuiyx", query: read });
    expect(out.permissionDecision).toBe("allow");
    expect(out.updatedInput).toEqual({ project_id: "jzjfpebcgstditmvuiyx", query: lookupSql(read) });
    const sqlText: string = out.updatedInput.query;
    expect(sqlText.startsWith("set transaction read only;\n")).toBe(true);
    expect(sqlText).toContain(`set local statement_timeout = '${LOOKUP_TIMEOUT}';`);
    expect(sqlText).toContain("perform pg_catalog.set_config('role', 'fa_lookup', true)");
    // The read itself goes last, untouched, so its rows are the ones that come back.
    expect(sqlText.endsWith(`\n${read}`)).toBe(true);
    // A call that names the statement `sql` keeps that name.
    expect(decide("select 1", { sql: "select 1" }).updatedInput).toEqual({ sql: lookupSql("select 1") });
    // Statements that ask are never rewritten.
    expect(decide("delete from actions").updatedInput).toBeUndefined();
  });
  it("lets a lookup read the server's catalog and statistics, and still asks for its other functions", () => {
    allow("select rolname, rolconfig from pg_catalog.pg_roles where rolconfig is not null");
    allow("select calls, max_exec_time, query from extensions.pg_stat_statements order by max_exec_time desc limit 20");
    allow("select pg_size_pretty(pg_total_relation_size('snapshots'))");
    allow("select usename, state, now() - xact_start from pg_stat_activity");
    allow("select name, setting from pg_settings where name like '%timeout%'");
    ask("select pg_stat_statements_reset()");
    ask("select pg_advisory_lock(1)");
    ask("select pg_cancel_backend(pid) from pg_stat_activity");
    ask("select pg_read_file('/etc/passwd')");
    ask("select pg_reload_conf()");
    ask("select pg_sleep(600)");
  });
  it("lets the daily GM session's hand-off through, and nothing shaped a little differently", () => {
    const session = { readThrough: "2026-12-21T17:00:00Z", note: "it's fine; update nothing", replies: [] } as unknown as GmSession;
    const q = gmSubmitSql(session, "2026-12-21");
    expect(isRead(q)).toBe(false);
    expect(isGmHandOff(q)).toBe(true);
    allow(q);
    // A write: it runs as written, never as a read-only lookup.
    expect(decide(q).updatedInput).toBeUndefined();
    ask(q.replace("'claude:gm-session'", "'kyle:site'"));
    ask(q.replace("insert into read_requests", "insert into actions"));
    ask(`${q}\nupdate actions set status = 'submitted';`);
    ask(q.replace("'hawks', 'claude'", "'hawks', 'kyle'"));
  });
  it("lets the hand-off store only its own two labels (audit S-03)", () => {
    // The guard's pinned labels are the ones the session writes.
    expect(GM_HAND_OFF_KINDS).toEqual({ snapshot: GM_DRAFT_KIND, request: GM_REQUEST_KIND });
    const q = gmSubmitSql({ readThrough: "2026-12-21T17:00:00Z", replies: [] } as unknown as GmSession, "2026-12-21");
    allow(q);
    // The same outline with another label (a Slack read, a FODS read, another read request) asks.
    for (const kind of ["hawks-league-talk", "fods-my-team", "fods-rosters", "gm-session", "gm-session-draftx"]) ask(q.replace(`'claude', '${GM_DRAFT_KIND}'`, `'claude', '${kind}'`));
    for (const kind of ["fods-page", "fantrax-team", "league-refresh", "gm-session-draft"]) ask(q.replace(`'hawks', '${GM_REQUEST_KIND}', s.id`, `'hawks', '${kind}', s.id`));
  });
});
