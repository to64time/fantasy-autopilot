import { describe, expect, it } from "vitest";
import { gmSubmitSql, type GmSession } from "../src/nba/gm-session";
// The repo's hook on Supabase's execute_sql (audit S-01): plain JavaScript, so Claude Code can run it with no build.
// @ts-expect-error no types for the hook file
import { LOOKUP_TIMEOUT, decide, isGmHandOff, isRead, lookupSql } from "../../../.claude/hooks/sql-guard.mjs";

const ask = (q: string) => expect(decide(q).permissionDecision, q).toBe("ask");
const allow = (q: string) => expect(decide(q).permissionDecision, q).toBe("allow");

describe("the SQL guard (Kyle, Dec 21 2026: ask before a command on the live database)", () => {
  it("lets one read-only statement run", () => {
    allow("select 1");
    allow("SELECT id, status, updated_at FROM actions WHERE league_id = 'hawks' ORDER BY created_at DESC LIMIT 20;");
    allow("with a as (select * from snapshots where kind = 'update me; drop table x') select count(*) from a");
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
  it("runs a read as a lookup: read-only, as fa_lookup, time-limited, every other field of the call kept", () => {
    const read = "select id, status from actions where league_id = 'hawks' -- newest first\norder by created_at desc limit 5";
    const out = decide(read, { project_id: "jzjfpebcgstditmvuiyx", query: read });
    expect(out.permissionDecision).toBe("allow");
    expect(out.updatedInput).toEqual({ project_id: "jzjfpebcgstditmvuiyx", query: lookupSql(read) });
    const sqlText: string = out.updatedInput.query;
    expect(sqlText.startsWith("set transaction read only;\n")).toBe(true);
    expect(sqlText).toContain(`set local statement_timeout = '${LOOKUP_TIMEOUT}';`);
    expect(sqlText).toContain("pg_catalog.set_config('role', rolname::text, true) from pg_catalog.pg_roles where rolname = 'fa_lookup'");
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
});
