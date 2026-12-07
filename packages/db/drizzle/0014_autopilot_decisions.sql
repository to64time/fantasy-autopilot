CREATE TABLE "autopilot_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"tier" text NOT NULL,
	"outcome" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"facts" jsonb,
	"due_at" timestamp with time zone,
	"action_id" text,
	"source" text NOT NULL,
	"result" text,
	"result_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "autopilot_decisions" ADD CONSTRAINT "autopilot_decisions_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "autopilot_decisions" ADD CONSTRAINT "autopilot_decisions_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "autopilot_decisions_recent" ON "autopilot_decisions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "autopilot_decisions_league_kind" ON "autopilot_decisions" USING btree ("league_id","kind","created_at");--> statement-breakpoint
-- Row-level security on with no policies, like every other table (0004): the anon key reaches nothing.
ALTER TABLE "autopilot_decisions" ENABLE ROW LEVEL SECURITY;
