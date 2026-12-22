-- Two guards on the live database (Kyle, Dec 21 2026, "do all 4": item 2, "a read-only login for lookups and a time
-- limit on slow commands"; audit S-01 and R-11). Every statement may run twice and changes nothing the second time:
-- once by hand on Kyle's OK with drizzle's record of this file (Actions was at its limit), once more if a migrator ever
-- runs it again.
--
-- 1. fa_lookup, the lookups' read-only login. It has no password and cannot sign in (NOLOGIN): the SQL guard
--    (.claude/hooks/sql-guard.mjs) turns a session's no-prompt read into that one statement run as fa_lookup inside a
--    read-only transaction, so a lookup changes no row even if the guard misjudged it. fa_lookup reads every table
--    (pg_read_all_data, past row-level security, which is on with no policies on every table) and the server's
--    statistics (pg_monitor: slow commands, sessions, settings); it can write nothing. The login running this file gets
--    SET on it (to switch to it) and not INHERIT (it gains nothing from it).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'fa_lookup') THEN
    -- A login that may not make a role reading past row-level security (a test's plain owner) skips this part; the
    -- guard's lookups then stay read-only, as itself.
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = current_user AND (rolsuper OR (rolcreaterole AND rolbypassrls))) THEN
      RAISE NOTICE 'fa_lookup was not created: % may not create a role that reads past row-level security', current_user;
      RETURN;
    END IF;
    CREATE ROLE fa_lookup NOLOGIN BYPASSRLS;
  END IF;
  GRANT pg_read_all_data TO fa_lookup;
  GRANT pg_monitor TO fa_lookup;
  GRANT fa_lookup TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
END
$$;
--> statement-breakpoint
-- 2. Time limits for the login that runs this file, the app's own (the jobs, the site, the migrations and the Supabase
--    connector all sign in as it). Before: 2 minutes for one statement (the server's default), no limit on a wait for a
--    lock, none on a transaction left open. Measured Dec 22 2026 in pg_stat_statements, which counts every statement
--    since Oct 19: the app's slowest took 0.9 s, a session's lookup 4.6 s. Inside a transaction that takes a lock,
--    `boundWaits` (src/locks.ts) still sets its own (a 10 s wait). A limit reaches a connection opened after it is set;
--    the pooler's open connections keep the old values until they are renewed.
ALTER ROLE CURRENT_USER SET statement_timeout = '60s';
--> statement-breakpoint
ALTER ROLE CURRENT_USER SET lock_timeout = '30s';
--> statement-breakpoint
ALTER ROLE CURRENT_USER SET idle_in_transaction_session_timeout = '60s';
