CREATE TABLE "browser_sessions" (
	"platform" "platform" PRIMARY KEY NOT NULL,
	"sealed" text NOT NULL,
	"user_agent" text,
	"saved_by" text NOT NULL,
	"saved_at" timestamp with time zone NOT NULL,
	"exported_at" timestamp with time zone NOT NULL,
	"last_check" text,
	"last_checked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "executor_leases" (
	"league_id" text PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"acquired_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "executor_leases" ADD CONSTRAINT "executor_leases_league_id_leagues_id_fk" FOREIGN KEY ("league_id") REFERENCES "public"."leagues"("id") ON DELETE no action ON UPDATE no action;