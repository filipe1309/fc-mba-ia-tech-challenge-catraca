CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES events(id),
  participant_user_id uuid REFERENCES users(id),
  buyer_email text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('storefront', 'partner')),
  code text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'declined', 'cancelled', 'refunded')),
  checked_in boolean NOT NULL DEFAULT false,
  price_paid_cents integer NOT NULL CHECK (price_paid_cents > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  checked_in_at timestamptz,
  CONSTRAINT tickets_channel_participant_consistency CHECK (
    (channel = 'partner' AND participant_user_id IS NULL)
    OR (channel = 'storefront' AND participant_user_id IS NOT NULL)
  ),
  CONSTRAINT tickets_checkin_timestamp_consistency CHECK (
    checked_in_at IS NULL OR checked_in
  )
);

CREATE INDEX tickets_event_status_idx ON tickets (event_id, status);
CREATE INDEX tickets_event_id_idx ON tickets (event_id, id);
CREATE INDEX tickets_participant_user_idx ON tickets (participant_user_id)
  WHERE participant_user_id IS NOT NULL;

CREATE TABLE payment_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL UNIQUE REFERENCES tickets(id),
  state text NOT NULL CHECK (state IN ('pending', 'completed', 'cancelled')),
  outcome text NOT NULL CHECK (outcome IN ('approved', 'declined')),
  due_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  cancelled_at timestamptz,
  terminal_reason text,
  CONSTRAINT payment_jobs_terminal_fields_consistency CHECK (
    (state = 'pending' AND completed_at IS NULL AND cancelled_at IS NULL AND terminal_reason IS NULL)
    OR (state = 'completed' AND completed_at IS NOT NULL AND cancelled_at IS NULL AND terminal_reason IS NULL)
    OR (state = 'cancelled' AND completed_at IS NULL AND cancelled_at IS NOT NULL
      AND terminal_reason IS NOT NULL
      AND terminal_reason IN ('event_cancelled', 'ticket_not_pending'))
  )
);

CREATE INDEX payment_jobs_pending_due_idx ON payment_jobs (due_at, id)
  WHERE state = 'pending';

CREATE FUNCTION prevent_payment_job_immutable_fields_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.outcome IS DISTINCT FROM OLD.outcome OR NEW.due_at IS DISTINCT FROM OLD.due_at THEN
    RAISE EXCEPTION USING MESSAGE = 'payment_job_immutable_fields';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_jobs_immutable_fields
BEFORE UPDATE ON payment_jobs
FOR EACH ROW
EXECUTE FUNCTION prevent_payment_job_immutable_fields_update();
