CREATE TABLE "scan_hits" (
	"id" text PRIMARY KEY NOT NULL,
	"scan_id" text NOT NULL,
	"league_id" text NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"path" text NOT NULL,
	"details" jsonb,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pushed_at" timestamp with time zone,
	"cleared_at" timestamp with time zone,
	"cleared_by" text
);
--> statement-breakpoint
CREATE TABLE "scans" (
	"id" text PRIMARY KEY NOT NULL,
	"league_id" text NOT NULL,
	"kind" text NOT NULL,
	"schedule" jsonb NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_note" text,
	CONSTRAINT "scans_kind" CHECK ("scans"."kind" in ('starter-trouble', 'waiver-gem', 'trade-watch', 'matchup-check'))
);
--> statement-breakpoint
ALTER TABLE "scan_hits" ADD CONSTRAINT "scan_hits_scan_id_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_hits" ADD CONSTRAINT "scan_hits_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scans" ADD CONSTRAINT "scans_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scan_hits_scan_key" ON "scan_hits" USING btree ("scan_id","key");--> statement-breakpoint
CREATE INDEX "scan_hits_open" ON "scan_hits" USING btree ("league_id","cleared_at");--> statement-breakpoint
CREATE INDEX "scans_league" ON "scans" USING btree ("league_id");--> statement-breakpoint
-- Row-level security on with no policies, like every other table (0004): the anon key reaches nothing.
ALTER TABLE "scans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scan_hits" ENABLE ROW LEVEL SECURITY;
