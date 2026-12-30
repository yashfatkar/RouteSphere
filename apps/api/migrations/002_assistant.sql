CREATE TABLE kb_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL UNIQUE,
  body text NOT NULL,
  roles text[] NOT NULL,
  content_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Deleting a document deletes its chunks, so removed text can never be found.
CREATE TABLE kb_chunks (
  id bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  content text NOT NULL,
  embedding double precision[],
  embed_version text,
  UNIQUE (document_id, seq)
);

CREATE TABLE assistant_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  request_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('answered','no_evidence','refused','error')),
  provider text,
  prompt_version text,
  tokens integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  sources text[] NOT NULL DEFAULT '{}',
  helpful boolean,
  correction text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE helper_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  state text NOT NULL CHECK (state IN ('observe','plan','await_approval','execute','done','rejected','escalated')),
  steps jsonb NOT NULL DEFAULT '[]',
  proposal jsonb,
  trip_id uuid REFERENCES trips(id),
  message text,
  decided_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
