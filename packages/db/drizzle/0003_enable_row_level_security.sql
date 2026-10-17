-- Supabase serves the public schema through its Data API to anyone holding the project's anon key, which Supabase
-- treats as public. Row-level security with no policies gives the anon and authenticated roles nothing: no rows read,
-- none written. The app connects with DATABASE_URL as the tables' owner, and an owner bypasses RLS (no FORCE), so it
-- keeps working. A new table needs the same line in its migration; test/rls.test.ts fails until it has it.
ALTER TABLE "leagues" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ruleset_versions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "snapshots" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "actions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "action_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "exceptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pauses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "manual_overrides" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "executor_leases" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "browser_sessions" ENABLE ROW LEVEL SECURITY;
