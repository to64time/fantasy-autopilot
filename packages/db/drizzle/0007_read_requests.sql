CREATE TABLE "read_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text NOT NULL,
	"kind" text NOT NULL,
	"target" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "read_requests_status" CHECK ("read_requests"."status" in ('pending', 'running', 'done', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "task_tokens" (
	"task_id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "read_requests" ADD CONSTRAINT "read_requests_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "read_requests_lookup" ON "read_requests" USING btree ("league_id","kind","requested_at");--> statement-breakpoint
-- Row-level security on with no policies, like every other table (0004): the anon key reaches nothing.
ALTER TABLE "read_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "task_tokens" ENABLE ROW LEVEL SECURITY;
