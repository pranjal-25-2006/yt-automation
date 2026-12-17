-- Phase 9: custom animation mode.
-- Claude writes a Remotion composition (TSX) for one card. Every row is one version of that code
-- and never changes after it is saved: a fix or a revision is a new row. A video version with
-- mode 'custom' points at one row through props.animationId and holds the slot text.
-- A row with template_name set is a reusable template: new slot text, same code, no Claude call.

CREATE TABLE animations (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  content_item_id TEXT REFERENCES content_items(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  aspect TEXT NOT NULL CHECK (aspect IN ('9:16','1:1','4:5')),
  duration_s REAL NOT NULL CHECK (duration_s >= 3 AND duration_s <= 60),
  code TEXT NOT NULL,
  slots TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  -- Automatic fixes Claude made to reach this code (0 to 2).
  fixes INTEGER NOT NULL DEFAULT 0 CHECK (fixes >= 0 AND fixes <= 2),
  -- Set on the row the checks last refused, so the user sees why.
  error TEXT,
  template_name TEXT,
  from_template_id TEXT REFERENCES animations(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_animations_client ON animations(client_id, created_at);
CREATE INDEX idx_animations_templates ON animations(client_id, template_name) WHERE template_name IS NOT NULL;

CREATE TRIGGER animations_code_frozen BEFORE UPDATE OF code, slots, duration_s, aspect, client_id ON animations
BEGIN
  SELECT RAISE(ABORT, 'Animation code never changes once saved. Save a new version instead.');
END;

-- Custom videos have no template.
CREATE TRIGGER videos_custom_needs_animation BEFORE INSERT ON videos
WHEN NEW.mode = 'custom' AND json_extract(COALESCE(NEW.props, '{}'), '$.animationId') IS NULL
BEGIN
  SELECT RAISE(ABORT, 'A custom video needs an animation');
END;
