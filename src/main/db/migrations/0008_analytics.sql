-- Phase 8: analytics and reports.
-- Daily snapshots already exist (analytics_snapshots, one row per post per IST date, lifetime numbers).

ALTER TABLE analytics_snapshots ADD COLUMN source TEXT NOT NULL DEFAULT 'provider' CHECK (source IN ('provider','manual'));

-- When the app last asked the provider for a post's numbers, and what went wrong if it failed.
ALTER TABLE posts ADD COLUMN metrics_at TEXT;
ALTER TABLE posts ADD COLUMN metrics_error TEXT;

-- One "What worked" summary per client per month (IST). Writing it again replaces it.
CREATE TABLE monthly_reports (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  summary TEXT NOT NULL,
  stats TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (client_id, month)
);
CREATE INDEX idx_snapshots_date ON analytics_snapshots(date);
