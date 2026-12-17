-- yt automation: Phase 4 (video templates).
-- The media library keeps every uploaded file the client owns (footage, images, music, voiceover).
-- Captions keep the word timings whisper.cpp found for one file. Videos record render progress.

CREATE TABLE media_assets (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  content_item_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('video','image','audio')),
  name TEXT NOT NULL,
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  duration_s REAL,
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_media_client ON media_assets(client_id, created_at);

CREATE TABLE captions (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  language TEXT NOT NULL DEFAULT 'auto',
  model TEXT NOT NULL,
  words TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_captions_asset ON captions(asset_id, created_at);

ALTER TABLE videos ADD COLUMN job_id TEXT;
ALTER TABLE videos ADD COLUMN progress REAL NOT NULL DEFAULT 0;
ALTER TABLE videos ADD COLUMN error TEXT;
ALTER TABLE videos ADD COLUMN duration_s REAL;
ALTER TABLE videos ADD COLUMN size_bytes INTEGER;
ALTER TABLE videos ADD COLUMN review_at TEXT;
CREATE INDEX idx_videos_item ON videos(content_item_id, version);

-- A video becomes 'approved' only when its latest video decision is an approval.
CREATE TRIGGER videos_approval_needs_record BEFORE UPDATE OF status ON videos
WHEN NEW.status = 'approved' AND OLD.status <> 'approved'
 AND COALESCE((
   SELECT decision FROM approvals
   WHERE entity_type = 'video' AND entity_id = NEW.id
   ORDER BY rowid DESC LIMIT 1), '') <> 'approved'
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: record an approval before marking a video approved');
END;

CREATE TRIGGER videos_insert_not_approved BEFORE INSERT ON videos
WHEN NEW.status = 'approved'
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: new video versions start as drafts');
END;

-- Approved videos are frozen. Changes make a new version instead.
CREATE TRIGGER videos_approved_frozen BEFORE UPDATE OF props, file_path, template, aspect ON videos
WHEN OLD.status = 'approved'
BEGIN
  SELECT RAISE(ABORT, 'An approved video cannot be changed. Make a new version.');
END;
