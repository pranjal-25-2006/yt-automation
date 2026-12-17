-- yt automation: initial schema (Phase 1). Full CRM schema so later phases add logic, not table rewrites.
-- IDs are UUID text. Timestamps are ISO-8601 UTC text. JSON columns hold JSON text.
-- Secrets are NEVER stored here: tokens live in the OS keychain (see connected_accounts.keychain_ref).

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  industry TEXT,
  city TEXT,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en','hi','hinglish')),
  brand_colors TEXT NOT NULL DEFAULT '[]',
  fonts TEXT NOT NULL DEFAULT '[]',
  logo_path TEXT,
  voice_notes TEXT,
  dos TEXT NOT NULL DEFAULT '[]',
  donts TEXT NOT NULL DEFAULT '[]',
  target_audience TEXT,
  offers TEXT,
  monthly_budget_inr REAL,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE connected_accounts (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('buffer','zernio','meta','manual')),
  platform TEXT,
  channel_id TEXT,
  handle TEXT,
  keychain_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE briefs (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  goal TEXT,
  platform TEXT,
  format TEXT,
  deadline TEXT,
  key_message TEXT,
  cta TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE refs (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('url','file')),
  url TEXT,
  file_path TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((kind = 'url' AND url IS NOT NULL) OR (kind = 'file' AND file_path IS NOT NULL))
);

CREATE TABLE competitors (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  handles TEXT NOT NULL DEFAULT '[]',
  ad_library TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE research_notes (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE content_items (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  brief_id TEXT REFERENCES briefs(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  hook TEXT,
  angle TEXT,
  format TEXT,
  source_type TEXT CHECK (source_type IN ('reference','competitor','trend','manual')),
  source_id TEXT,
  status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN (
    'idea','scripting','script_review','editing','video_review',
    'approved','scheduled','published','reported')),
  board_position REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE scripts (
  id TEXT PRIMARY KEY,
  content_item_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  language TEXT NOT NULL CHECK (language IN ('en','hi','hinglish')),
  duration_target_s INTEGER,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','approved','rejected')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (content_item_id, version)
);

CREATE TABLE videos (
  id TEXT PRIMARY KEY,
  content_item_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('template','custom','generative','upload')),
  template TEXT,
  aspect TEXT NOT NULL DEFAULT '9:16' CHECK (aspect IN ('9:16','1:1','4:5')),
  render_settings TEXT NOT NULL DEFAULT '{}',
  props TEXT,
  file_path TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','rendering','ready','failed','approved','rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (content_item_id, version)
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('script','video','content_item')),
  entity_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','changes_requested')),
  approved_by TEXT NOT NULL,
  comments TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  content_item_id TEXT NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  video_id TEXT REFERENCES videos(id) ON DELETE SET NULL,
  connected_account_id TEXT REFERENCES connected_accounts(id) ON DELETE SET NULL,
  caption TEXT,
  hashtags TEXT NOT NULL DEFAULT '[]',
  scheduled_at TEXT,
  provider TEXT CHECK (provider IN ('buffer','zernio','meta','manual')),
  provider_post_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','published','failed','cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Approval gate, enforced by the database. No app setting can bypass it.
CREATE TRIGGER posts_gate_insert BEFORE INSERT ON posts
WHEN NEW.status IN ('scheduled','published')
 AND COALESCE((SELECT status FROM content_items WHERE id = NEW.content_item_id), '')
     NOT IN ('approved','scheduled','published','reported')
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: post needs an approved content item');
END;

CREATE TRIGGER posts_gate_update BEFORE UPDATE OF status, content_item_id ON posts
WHEN NEW.status IN ('scheduled','published')
 AND COALESCE((SELECT status FROM content_items WHERE id = NEW.content_item_id), '')
     NOT IN ('approved','scheduled','published','reported')
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: post needs an approved content item');
END;

-- A content item can only become 'approved' if an approval row exists for it.
CREATE TRIGGER content_items_approval_needs_record BEFORE UPDATE OF status ON content_items
WHEN NEW.status = 'approved' AND OLD.status <> 'approved'
 AND NOT EXISTS (
   SELECT 1 FROM approvals
   WHERE entity_type = 'content_item' AND entity_id = NEW.id AND decision = 'approved')
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: record an approval before marking approved');
END;

CREATE TRIGGER content_items_insert_not_approved BEFORE INSERT ON content_items
WHEN NEW.status IN ('approved','scheduled','published','reported')
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: new content items start before approval');
END;

CREATE TABLE analytics_snapshots (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  reach INTEGER,
  views INTEGER,
  likes INTEGER,
  comments INTEGER,
  saves INTEGER,
  shares INTEGER,
  profile_visits INTEGER,
  follows INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (post_id, date)
);

CREATE TABLE usage_log (
  id TEXT PRIMARY KEY,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  content_item_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  step TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL,
  cost_inr REAL NOT NULL,
  inr_rate REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  owner TEXT,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  linked_type TEXT,
  linked_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','cancelled')),
  payload TEXT NOT NULL DEFAULT '{}',
  result TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_content_client_status ON content_items(client_id, status);
CREATE INDEX idx_posts_scheduled ON posts(scheduled_at);
CREATE INDEX idx_usage_client_month ON usage_log(client_id, created_at);
CREATE INDEX idx_snapshots_post ON analytics_snapshots(post_id, date);
CREATE INDEX idx_approvals_entity ON approvals(entity_type, entity_id);
CREATE INDEX idx_jobs_status ON jobs(status, created_at);
