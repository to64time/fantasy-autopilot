ALTER TABLE "executor_leases" ADD COLUMN "last_pass_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leagues" ADD COLUMN "registry" jsonb;