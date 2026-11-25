-- The ledger's lifecycle, enforced by the database as well as by @fa/db `transition` (audit BUG-208): whoever writes,
-- a status change outside @fa/core ACTION_TRANSITIONS, a move confirmed without what the platform showed on its re-read
-- (`platform_ref`, hard rule 3), or an event that does not match its row is refused. A note (an event from a status to
-- the same status) stays allowed. `action_status_allowed` must match ACTION_TRANSITIONS; packages/db/test/ledger.test.ts
-- compares every pair.
CREATE OR REPLACE FUNCTION action_status_allowed(from_status action_status, to_status action_status) RETURNS boolean AS $$
  SELECT CASE from_status
    WHEN 'proposed' THEN to_status IN ('awaiting_approval', 'alerted', 'submitted', 'expired', 'cancelled')
    WHEN 'awaiting_approval' THEN to_status IN ('submitted', 'alerted', 'expired', 'cancelled')
    WHEN 'alerted' THEN to_status IN ('confirmed', 'reported_done', 'expired', 'cancelled')
    WHEN 'submitted' THEN to_status IN ('confirmed', 'failed', 'expired', 'cancelled')
    WHEN 'reported_done' THEN to_status IN ('confirmed')
    ELSE false
  END
$$ LANGUAGE sql IMMUTABLE;
--> statement-breakpoint
-- A row's status moves only along the lifecycle, and a confirmed row always says what the platform showed.
CREATE OR REPLACE FUNCTION refuse_action_status_skip() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT action_status_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'actions.status cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'confirmed' AND (OLD.status IS DISTINCT FROM 'confirmed' OR NEW.platform_ref IS DISTINCT FROM OLD.platform_ref)
     AND (NEW.platform_ref IS NULL OR btrim(NEW.platform_ref) = '') THEN
    RAISE EXCEPTION 'actions.status confirmed needs platform_ref (what the platform showed on its re-read)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER actions_status_lifecycle
  BEFORE UPDATE ON actions
  FOR EACH ROW EXECUTE FUNCTION refuse_action_status_skip();
--> statement-breakpoint
-- Every event is a step of the lifecycle (the first one `proposed`; a note keeps the status) and ends in the status
-- its row now has: the history can never say a move went somewhere it did not.
CREATE OR REPLACE FUNCTION refuse_event_status_skip() RETURNS trigger AS $$
DECLARE
  current_status action_status;
BEGIN
  IF NEW.from_status IS NULL THEN
    IF NEW.to_status <> 'proposed' THEN
      RAISE EXCEPTION 'action_events: a move''s first event is proposed, not %', NEW.to_status USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.from_status <> NEW.to_status AND NOT action_status_allowed(NEW.from_status, NEW.to_status) THEN
    RAISE EXCEPTION 'action_events cannot record % to %', NEW.from_status, NEW.to_status USING ERRCODE = 'P0001';
  END IF;
  SELECT status INTO current_status FROM actions WHERE id = NEW.action_id;
  IF current_status IS DISTINCT FROM NEW.to_status THEN
    RAISE EXCEPTION 'action_events: the event ends in % but the action is %', NEW.to_status, current_status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER action_events_lifecycle
  BEFORE INSERT ON action_events
  FOR EACH ROW EXECUTE FUNCTION refuse_event_status_skip();
