-- The ledger's lifecycle on insert too (audit Dec 22 2026, B-06): migration 0012's guard refused a status that skips
-- a step, or a confirmed move without what the platform showed, only when a row was changed. A row could still be
-- created in any status, so a repair statement typed during an incident could insert a move as confirmed with no
-- platform reference and no history. Every move starts `proposed`, with no platform reference, as @fa/db `recordIntent`
-- has always written it; it then moves only along the lifecycle (0012). Running this file twice changes nothing.
CREATE OR REPLACE FUNCTION refuse_action_insert_skip() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'proposed' THEN
    RAISE EXCEPTION 'actions: a move starts proposed, not % (it then moves along the lifecycle)', NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.platform_ref IS NOT NULL THEN
    RAISE EXCEPTION 'actions: a new move has no platform_ref (that comes from the platform''s re-read, on confirmed)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS actions_insert_lifecycle ON actions;
--> statement-breakpoint
CREATE TRIGGER actions_insert_lifecycle
  BEFORE INSERT ON actions
  FOR EACH ROW EXECUTE FUNCTION refuse_action_insert_skip();
