-- yt automation: Phase 7 (one pipeline per client).
-- A run is one prompt for one client. Its cards are ordinary content cards, so the board, the
-- script and video approval gates and posting all work on them unchanged.

CREATE TABLE pipeline_runs (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 10),
  template TEXT,
  duration_s INTEGER NOT NULL DEFAULT 30,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','auto','client')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','waiting_review','waiting_limit','done','failed','cancelled')),
  step TEXT,
  error TEXT,
  retry_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_pipeline_runs_client ON pipeline_runs(client_id, created_at);
CREATE INDEX idx_pipeline_runs_status ON pipeline_runs(status);

CREATE TABLE pipeline_items (
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  content_item_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  template TEXT NOT NULL,
  position INTEGER NOT NULL,
  note TEXT,
  PRIMARY KEY (run_id, content_item_id)
);
CREATE INDEX idx_pipeline_items_card ON pipeline_items(content_item_id);

-- A client's saved video style ("training"), and the weekly auto run that plans next week's posts.
-- The auto run only makes drafts: every script and video still waits for a person's approval,
-- and posts are scheduled only from the weekly approval screen.
CREATE TABLE client_styles (
  client_id TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  summary TEXT NOT NULL DEFAULT '',
  default_template TEXT,
  duration_s INTEGER NOT NULL DEFAULT 30 CHECK (duration_s BETWEEN 10 AND 90),
  post_days TEXT NOT NULL DEFAULT '[1,2,3,4,5,6,0]',
  post_times TEXT NOT NULL DEFAULT '["19:00"]',
  weekly_prompt TEXT NOT NULL DEFAULT '',
  auto_on INTEGER NOT NULL DEFAULT 0 CHECK (auto_on IN (0, 1)),
  plan_day INTEGER NOT NULL DEFAULT 5 CHECK (plan_day BETWEEN 0 AND 6),
  plan_hour INTEGER NOT NULL DEFAULT 10 CHECK (plan_hour BETWEEN 0 AND 23),
  destination TEXT,
  trained_at TEXT,
  updated_at TEXT NOT NULL
);

-- The client dashboard (a separate web app). Clients log in there, approve drafts and send
-- briefs; this app syncs with it. A client's approval of a video is recorded but never schedules
-- anything: the agency still confirms every post on the This week screen.
CREATE TABLE dashboard_logins (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  -- scrypt hash of a new temporary password, sent on the next sync and then cleared.
  pending_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_dashboard_logins_client ON dashboard_logins(client_id);

-- Logins removed here that the next sync removes on the dashboard too.
CREATE TABLE dashboard_removed (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

-- Briefs clients sent from the dashboard. Nothing runs until someone here presses Run.
CREATE TABLE client_briefs (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  by_name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count BETWEEN 1 AND 10),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','started','dismissed')),
  run_id TEXT,
  -- The status last reported back to the dashboard.
  reported TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_client_briefs_client ON client_briefs(client_id, created_at);

-- Decisions clients made on the dashboard, kept even when they could not be applied.
CREATE TABLE client_decisions (
  draft_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  content_item_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('script','video')),
  decision TEXT NOT NULL CHECK (decision IN ('approved','changes')),
  decided_by TEXT NOT NULL,
  comment TEXT,
  decided_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX idx_client_decisions_client ON client_decisions(client_id, received_at);

-- Video previews already uploaded for the dashboard.
CREATE TABLE dashboard_uploads (
  video_id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
