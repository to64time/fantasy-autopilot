import { describe, expect, it } from "vitest";
import { gmSubmitSql, type GmSession } from "../src/nba/gm-session";
// The repo's hook on Supabase's execute_sql (audit S-01): plain JavaScript, so Claude Code can run it with no build.
// @ts-expect-error no types for the hook file
import { decide, isGmHandOff, isRead } from "../../../.claude/hooks/sql-guard.mjs";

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
  it("lets the daily GM session's hand-off through, and nothing shaped a little differently", () => {
    const session = { readThrough: "2026-12-21T17:00:00Z", note: "it's fine; update nothing", replies: [] } as unknown as GmSession;
    const q = gmSubmitSql(session, "2026-12-21");
    expect(isRead(q)).toBe(false);
    expect(isGmHandOff(q)).toBe(true);
    allow(q);
    ask(q.replace("'claude:gm-session'", "'kyle:site'"));
    ask(q.replace("insert into read_requests", "insert into actions"));
    ask(`${q}\nupdate actions set status = 'submitted';`);
    ask(q.replace("'hawks', 'claude'", "'hawks', 'kyle'"));
  });
});
