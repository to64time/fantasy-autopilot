CREATE TABLE "executor_wakeups" (
	"action_id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "executor_wakeups" ADD CONSTRAINT "executor_wakeups_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Row-level security on with no policies, like every other table (0004): the anon key reaches nothing.
ALTER TABLE "executor_wakeups" ENABLE ROW LEVEL SECURITY;