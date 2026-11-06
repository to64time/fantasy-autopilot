CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text,
	"notice_group" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"path" text,
	"action_id" text,
	"message" jsonb,
	"delivery" text NOT NULL,
	"held_until" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_group" CHECK ("notifications"."notice_group" in ('decision', 'warning', 'outcome', 'intel', 'reminder', 'report')),
	CONSTRAINT "notifications_delivery" CHECK ("notifications"."delivery" in ('ring', 'held', 'inbox'))
);
--> statement-breakpoint
CREATE INDEX "notifications_league_created" ON "notifications" USING btree ("league_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_held" ON "notifications" USING btree ("delivery","held_until");--> statement-breakpoint
-- Row-level security on with no policies, like every other table (0004): the anon key reaches nothing.
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
