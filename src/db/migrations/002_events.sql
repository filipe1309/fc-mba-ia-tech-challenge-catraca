CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  starts_at timestamptz NOT NULL,
  venue text NOT NULL CHECK (length(trim(venue)) BETWEEN 1 AND 200),
  capacity integer NOT NULL CHECK (capacity > 0),
  price_cents integer NOT NULL CHECK (price_cents > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX events_public_listing_idx ON events (starts_at, id) WHERE status = 'published';
CREATE INDEX events_organizer_listing_idx ON events (organizer_id, created_at DESC, id);
