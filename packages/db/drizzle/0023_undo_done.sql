-- A Done Kyle tapped by mistake can be taken back for 24 hours (audit Dec 22 2026, U-08; Kyle's card Dec 22 2026,
-- "Undo for 24 hours"): `reported_done` may now step back to `alerted`, the by-hand card it came from. Who may do it
-- and until when is @fa/db `undoDone` (only Kyle's own Done, within 24 hours, from the site's Undo). Everything else in
-- migration 0012's lifecycle is unchanged; `action_status_allowed` must match @fa/core ACTION_TRANSITIONS, and
-- packages/db/test/ledger.test.ts compares every pair. Running this file twice changes nothing.
CREATE OR REPLACE FUNCTION action_status_allowed(from_status action_status, to_status action_status) RETURNS boolean AS $$
  SELECT CASE from_status
    WHEN 'proposed' THEN to_status IN ('awaiting_approval', 'alerted', 'submitted', 'expired', 'cancelled')
    WHEN 'awaiting_approval' THEN to_status IN ('submitted', 'alerted', 'expired', 'cancelled')
    WHEN 'alerted' THEN to_status IN ('confirmed', 'reported_done', 'expired', 'cancelled')
    WHEN 'submitted' THEN to_status IN ('confirmed', 'failed', 'expired', 'cancelled')
    WHEN 'reported_done' THEN to_status IN ('confirmed', 'alerted')
    ELSE false
  END
$$ LANGUAGE sql IMMUTABLE;
