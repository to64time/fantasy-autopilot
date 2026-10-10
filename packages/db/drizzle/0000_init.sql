CREATE TYPE "public"."action_status" AS ENUM('proposed', 'awaiting_approval', 'alerted', 'submitted', 'confirmed', 'reported_done', 'failed', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."action_type" AS ENUM('set_lineup', 'move_to_ir', 'add', 'drop', 'add_drop', 'waiver_claim', 'trade_propose', 'trade_respond', 'contract', 'draft_pick');--> statement-breakpoint
CREATE TYPE "public"."automation_level" AS ENUM('off', 'observe', 'recommend', 'approve', 'auto');--> statement-breakpoint
CREATE TYPE "public"."document_kind" AS ENUM('platform-settings', 'rulebook', 'cba', 'user-statement', 'derived-data');--> statement-breakpoint
CREATE TYPE "public"."exception_status" AS ENUM('open', 'resolved', 'overridden');--> statement-breakpoint
CREATE TYPE "public"."override_kind" AS ENUM('detected', 'explicit');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('yahoo', 'fods', 'manual');--> statement-breakpoint
CREATE TYPE "public"."ruleset_status" AS ENUM('draft', 'accepted', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."sport" AS ENUM('nfl', 'nba');--> statement-breakpoint
CREATE TABLE "action_events" (
	"id" text PRIMARY KEY NOT NULL,
	"action_id" text NOT NULL,
	"from_status" "action_status",
	"to_status" "action_status" NOT NULL,
	"actor" text NOT NULL,
	"note" text,
	"data" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "actions" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text NOT NULL,
	"period_key" text NOT NULL,
	"type" "action_type" NOT NULL,
	"status" "action_status" DEFAULT 'proposed' NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"explanation" jsonb,
	"provenance" jsonb,
	"plan_id" text,
	"approval_expires_at" timestamp with time zone,
	"platform_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text NOT NULL,
	"title" text NOT NULL,
	"kind" "document_kind" NOT NULL,
	"storage_path" text,
	"sha256" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "exceptions" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text,
	"action_id" text,
	"kind" text NOT NULL,
	"message" text NOT NULL,
	"blocks" jsonb,
	"status" "exception_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text
);
--> statement-breakpoint
CREATE TABLE "leagues" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"sport" "sport" NOT NULL,
	"platform" "platform" NOT NULL,
	"platform_league_id" text,
	"platform_team_id" text,
	"timezone" text DEFAULT 'America/Los_Angeles' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual_overrides" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text NOT NULL,
	"period_key" text NOT NULL,
	"kind" "override_kind" NOT NULL,
	"player_id" text NOT NULL,
	"slot" text,
	"snapshot_id" text,
	"note" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pauses" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text,
	"action_type" "action_type",
	"reason" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "pauses_scope" CHECK ("pauses"."action_type" IS NULL OR "pauses"."league_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "ruleset_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text NOT NULL,
	"version" integer NOT NULL,
	"status" "ruleset_status" NOT NULL,
	"effective_season" integer NOT NULL,
	"effective_from_week" integer,
	"effective_from_date" text,
	"ruleset" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"period_key" text,
	"fetched_at" timestamp with time zone NOT NULL,
	"sha256" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "action_events" ADD CONSTRAINT "action_events_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_overrides" ADD CONSTRAINT "manual_overrides_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_overrides" ADD CONSTRAINT "manual_overrides_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pauses" ADD CONSTRAINT "pauses_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ruleset_versions" ADD CONSTRAINT "ruleset_versions_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_events_action" ON "action_events" USING btree ("action_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "actions_idempotency_key" ON "actions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "actions_league_status" ON "actions" USING btree ("league_id","status");--> statement-breakpoint
CREATE INDEX "actions_league_period" ON "actions" USING btree ("league_id","period_key");--> statement-breakpoint
CREATE INDEX "exceptions_open" ON "exceptions" USING btree ("status","league_id");--> statement-breakpoint
CREATE UNIQUE INDEX "manual_overrides_unique" ON "manual_overrides" USING btree ("league_id","period_key","player_id","kind");--> statement-breakpoint
CREATE INDEX "pauses_active" ON "pauses" USING btree ("cleared_at","league_id","action_type");--> statement-breakpoint
CREATE UNIQUE INDEX "ruleset_versions_league_version" ON "ruleset_versions" USING btree ("league_id","version");--> statement-breakpoint
CREATE INDEX "snapshots_lookup" ON "snapshots" USING btree ("league_id","kind","fetched_at");