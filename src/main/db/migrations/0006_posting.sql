-- yt automation: Phase 6 (posting).
-- A posting connection is one client's own key for one provider (Buffer, Zernio or Meta).
-- The key itself lives in the OS keychain under keychain_ref; only the reference is stored here.
-- Each connected_accounts row is one channel (an Instagram account, a Page...) seen through a connection.

CREATE TABLE posting_connections (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('buffer','zernio','meta')),
  label TEXT NOT NULL,
  org_id TEXT,
  keychain_ref TEXT NOT NULL,
  last_error TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_posting_connections_client ON posting_connections(client_id);

ALTER TABLE connected_accounts ADD COLUMN connection_id TEXT REFERENCES posting_connections(id) ON DELETE CASCADE;
ALTER TABLE connected_accounts ADD COLUMN display_name TEXT;
ALTER TABLE connected_accounts ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1));
CREATE INDEX idx_connected_accounts_connection ON connected_accounts(connection_id);

ALTER TABLE posts ADD COLUMN platform TEXT;
ALTER TABLE posts ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata';
ALTER TABLE posts ADD COLUMN scheduled_by TEXT;
ALTER TABLE posts ADD COLUMN provider_status TEXT;
ALTER TABLE posts ADD COLUMN published_url TEXT;
ALTER TABLE posts ADD COLUMN published_at TEXT;
ALTER TABLE posts ADD COLUMN export_path TEXT;
ALTER TABLE posts ADD COLUMN error TEXT;
ALTER TABLE posts ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN checked_at TEXT;
CREATE INDEX idx_posts_item ON posts(content_item_id, created_at);
CREATE INDEX idx_posts_due ON posts(status, provider, scheduled_at);

-- Second half of the approval gate: a post can only be scheduled or published with a video
-- version of the same card that was itself approved. No app setting can bypass this.
CREATE TRIGGER posts_video_gate_insert BEFORE INSERT ON posts
WHEN NEW.status IN ('scheduled','published')
 AND (NEW.video_id IS NULL OR COALESCE((
   SELECT status FROM videos WHERE id = NEW.video_id AND content_item_id = NEW.content_item_id), '') <> 'approved')
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: post needs an approved video version of this card');
END;

CREATE TRIGGER posts_video_gate_update BEFORE UPDATE OF status, video_id, content_item_id ON posts
WHEN NEW.status IN ('scheduled','published')
 AND (NEW.video_id IS NULL OR COALESCE((
   SELECT status FROM videos WHERE id = NEW.video_id AND content_item_id = NEW.content_item_id), '') <> 'approved')
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: post needs an approved video version of this card');
END;

-- What was approved for posting is what goes out: a scheduled or published post cannot be edited.
-- The account link may only drop to NULL, which happens when a connection is removed later;
-- removing a connection with scheduled posts is refused in the app.
CREATE TRIGGER posts_frozen_once_scheduled BEFORE UPDATE OF video_id, caption, hashtags, connected_account_id, provider ON posts
WHEN OLD.status IN ('scheduled','published')
  AND (NEW.video_id IS NOT OLD.video_id
    OR NEW.caption IS NOT OLD.caption
    OR NEW.hashtags IS NOT OLD.hashtags
    OR NEW.provider IS NOT OLD.provider
    OR (NEW.connected_account_id IS NOT OLD.connected_account_id AND NEW.connected_account_id IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT, 'A scheduled post cannot be changed. Cancel it and schedule a new one.');
END;
