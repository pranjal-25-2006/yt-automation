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
