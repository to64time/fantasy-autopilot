-- action_events is the permanent history of every move. Nothing may edit or remove a row.
CREATE OR REPLACE FUNCTION refuse_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER action_events_append_only
  BEFORE UPDATE OR DELETE ON action_events
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
--> statement-breakpoint
-- A row in the ledger keeps its identity, type and contents forever; only its status and verification change.
CREATE OR REPLACE FUNCTION refuse_action_rewrite() RETURNS trigger AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.league_id <> OLD.league_id OR NEW.period_key <> OLD.period_key
     OR NEW.type <> OLD.type OR NEW.idempotency_key <> OLD.idempotency_key
     OR NEW.payload::text <> OLD.payload::text OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'actions.% is immutable once recorded', 'identity/payload' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER actions_immutable_core
  BEFORE UPDATE ON actions
  FOR EACH ROW EXECUTE FUNCTION refuse_action_rewrite();
--> statement-breakpoint
CREATE TRIGGER actions_no_delete
  BEFORE DELETE ON actions
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
