CREATE INDEX "actions_status" ON "actions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "notifications_created" ON "notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "snapshots_kind_fetched" ON "snapshots" USING btree ("kind","fetched_at");--> statement-breakpoint
CREATE INDEX "snapshots_league_kind_period" ON "snapshots" USING btree ("league_id","kind","period_key");