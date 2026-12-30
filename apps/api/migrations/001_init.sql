-- Owner of every table is the Node API, except gps_events and
-- latest_positions, which only the Python tracking service writes.

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('dispatcher','driver','warehouse','customer','admin')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX refresh_tokens_user ON refresh_tokens(user_id);

CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);

CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plate text NOT NULL UNIQUE,
  type text NOT NULL CHECK (type IN ('bike','van','truck')),
  capacity_kg integer NOT NULL CHECK (capacity_kg > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','retired')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  licence_no text NOT NULL UNIQUE,
  phone text NOT NULL,
  available boolean NOT NULL DEFAULT true
);

CREATE SEQUENCE shipment_code START 1001;
CREATE TABLE shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'SHP-' || nextval('shipment_code'),
  customer_id uuid NOT NULL REFERENCES users(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  receiver_name text NOT NULL,
  address text NOT NULL,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  weight_kg double precision NOT NULL CHECK (weight_kg > 0),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created','received','assigned','in_transit','delivered','failed','cancelled')),
  delayed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (window_end > window_start)
);
CREATE INDEX shipments_status ON shipments(status, window_end);
CREATE INDEX shipments_customer ON shipments(customer_id, created_at DESC);

CREATE TABLE status_events (
  id bigserial PRIMARY KEY,
  shipment_id uuid NOT NULL REFERENCES shipments(id),
  from_status text,
  to_status text NOT NULL,
  actor_id uuid REFERENCES users(id),
  note text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX status_events_shipment ON status_events(shipment_id, id);

CREATE SEQUENCE trip_code START 101;
CREATE TABLE trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT 'TRP-' || nextval('trip_code'),
  driver_id uuid NOT NULL REFERENCES drivers(id),
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','completed','cancelled')),
  total_km double precision NOT NULL,
  total_min double precision NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  ended_at timestamptz
);
-- The database itself refuses to double-book a driver or a vehicle.
CREATE UNIQUE INDEX one_open_trip_per_driver ON trips(driver_id) WHERE status IN ('planned','active');
CREATE UNIQUE INDEX one_open_trip_per_vehicle ON trips(vehicle_id) WHERE status IN ('planned','active');

CREATE TABLE trip_stops (
  trip_id uuid NOT NULL REFERENCES trips(id),
  shipment_id uuid NOT NULL REFERENCES shipments(id),
  seq integer NOT NULL,
  leg_km double precision NOT NULL,
  eta_at timestamptz NOT NULL,
  late boolean NOT NULL DEFAULT false,
  PRIMARY KEY (trip_id, shipment_id),
  UNIQUE (trip_id, seq)
);
CREATE INDEX trip_stops_shipment ON trip_stops(shipment_id);

CREATE TABLE gps_events (
  id bigserial PRIMARY KEY,
  event_id text NOT NULL UNIQUE,
  trip_id uuid NOT NULL REFERENCES trips(id),
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  source text NOT NULL CHECK (source IN ('device','simulator')),
  result text NOT NULL CHECK (result IN ('accepted','out_of_order','suspect')),
  recorded_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gps_events_trip ON gps_events(trip_id, recorded_at);
CREATE INDEX gps_events_vehicle ON gps_events(vehicle_id, recorded_at);

CREATE TABLE latest_positions (
  vehicle_id uuid PRIMARY KEY REFERENCES vehicles(id),
  trip_id uuid NOT NULL REFERENCES trips(id),
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  recorded_at timestamptz NOT NULL
);

CREATE TABLE proofs (
  shipment_id uuid PRIMARY KEY REFERENCES shipments(id),
  received_by text NOT NULL,
  note text,
  signature_png text NOT NULL,
  driver_id uuid NOT NULL REFERENCES drivers(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE maintenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES vehicles(id),
  title text NOT NULL,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','in_shop','done')),
  done_at timestamptz
);

-- Outbox: written in the same transaction as the change it reports.
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  shipment_id uuid REFERENCES shipments(id),
  message text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  receipt text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_due ON notifications(next_attempt_at) WHERE status = 'pending';
CREATE INDEX notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE webhook_events (
  event_id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE idempotency_keys (
  user_id uuid NOT NULL REFERENCES users(id),
  key text NOT NULL,
  request_hash text NOT NULL,
  trip_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity_id text,
  data jsonb NOT NULL DEFAULT '{}',
  request_id text,
  at timestamptz NOT NULL DEFAULT now()
);
