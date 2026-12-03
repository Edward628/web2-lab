-- The server schema; applied at every start by migrate() (src/db.js), so it must
-- stay safe to run again (IF NOT EXISTS, or a DO block that checks first). Projects
-- have dev/prod environments (D-007); each environment has SDK keys and a configuration
-- version (D-010); a flag's settings per environment are stored in the C-001 shape (rules,
-- variants as JSONB). Events (C-003) fill exposures, conversions and last_evaluated_at.
CREATE TABLE IF NOT EXISTS projects (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Unique names (review S5): the seed finds ParkingLot by name, and two seeds at the
-- same time must not create it twice. An index, so it is added to an existing table too.
CREATE UNIQUE INDEX IF NOT EXISTS projects_name_key ON projects (name);

CREATE TABLE IF NOT EXISTS environments (
  id             serial PRIMARY KEY,
  project_id     integer NOT NULL REFERENCES projects (id),
  name           text NOT NULL CHECK (name IN ('dev', 'prod')),
  config_version integer NOT NULL DEFAULT 1,
  UNIQUE (project_id, name)
);

CREATE TABLE IF NOT EXISTS sdk_keys (
  key            text PRIMARY KEY,
  environment_id integer NOT NULL REFERENCES environments (id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flags (
  id         serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects (id),
  key        text NOT NULL,
  type       text NOT NULL CHECK (type IN ('boolean', 'multivariate')),
  UNIQUE (project_id, key)
);

CREATE TABLE IF NOT EXISTS flag_environments (
  flag_id        integer NOT NULL REFERENCES flags (id),
  environment_id integer NOT NULL REFERENCES environments (id),
  enabled        boolean NOT NULL,
  "default"      jsonb NOT NULL,
  rules          jsonb NOT NULL DEFAULT '[]',
  variants       jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (flag_id, environment_id)
);

-- Stale flags (D-005): set by the SDK's evaluation counts (C-003).
ALTER TABLE flag_environments ADD COLUMN IF NOT EXISTS last_evaluated_at timestamptz;

-- An experiment = one flag in one environment, with its metric (C-003).
CREATE TABLE IF NOT EXISTS experiments (
  id             serial PRIMARY KEY,
  flag_id        integer NOT NULL REFERENCES flags (id),
  environment_id integer NOT NULL REFERENCES environments (id),
  metric         text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (flag_id, environment_id)
);

-- The minimum sample of each experiment (D-001, D-021): baseline conversion rate and
-- minimum detectable effect, both as fractions; defaults 20% and +10 points.
ALTER TABLE experiments
  ADD COLUMN IF NOT EXISTS baseline_rate double precision NOT NULL DEFAULT 0.2
    CHECK (baseline_rate > 0 AND baseline_rate < 1),
  ADD COLUMN IF NOT EXISTS mde double precision NOT NULL DEFAULT 0.1
    CHECK (mde > 0 AND baseline_rate + mde < 1);

-- Once per user and experiment; the first variant seen is kept (D-005).
CREATE TABLE IF NOT EXISTS exposures (
  experiment_id integer NOT NULL REFERENCES experiments (id),
  user_id       text NOT NULL,
  variant       jsonb NOT NULL,
  exposed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (experiment_id, user_id)
);

-- Once per user and experiment, and only after an exposure (D-005): the foreign key
-- makes a conversion without a stored exposure impossible.
CREATE TABLE IF NOT EXISTS conversions (
  experiment_id integer NOT NULL,
  user_id       text NOT NULL,
  converted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (experiment_id, user_id),
  FOREIGN KEY (experiment_id, user_id) REFERENCES exposures (experiment_id, user_id)
);

-- Every event id already handled, per environment: a resent event is ignored (C-003).
CREATE TABLE IF NOT EXISTS ingested_events (
  environment_id integer NOT NULL REFERENCES environments (id),
  id             text NOT NULL,
  ingested_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (environment_id, id)
);

-- Every change made through the admin API (C-007, D-020): one row per real change, in
-- the same transaction as the change and the config_version bump. One admin (D-008),
-- so no actor column.
CREATE TABLE IF NOT EXISTS audit_log (
  id             serial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  environment_id integer NOT NULL REFERENCES environments (id),
  flag_id        integer NOT NULL REFERENCES flags (id),
  action         text NOT NULL CHECK (action IN ('enable', 'disable', 'rollout', 'rules')),
  before         jsonb NOT NULL,
  after          jsonb NOT NULL,
  config_version integer NOT NULL
);

-- The `rules` action (C-007, DS-web2-flag-detail): a table made before it has the older
-- CHECK, so it is swapped once; later starts see `rules` in it and skip the ALTER (and its lock).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'audit_log'::regclass AND conname = 'audit_log_action_check'
                    AND pg_get_constraintdef(oid) LIKE '%''rules''%') THEN
    ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;
    ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check
      CHECK (action IN ('enable', 'disable', 'rollout', 'rules'));
  END IF;
END $$;
