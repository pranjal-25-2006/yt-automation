-- yt automation: Phase 3 (Claude core and scripts).
-- Scripts keep every version. Each version records how it was made and an optional note.
-- Usage rows record whether the call went over the client's budget on purpose.

ALTER TABLE scripts ADD COLUMN source TEXT NOT NULL DEFAULT 'generated'
  CHECK (source IN ('generated','edited','section','hook_choice'));
ALTER TABLE scripts ADD COLUMN change_note TEXT;
ALTER TABLE usage_log ADD COLUMN budget_override INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_scripts_item ON scripts(content_item_id, version);
CREATE INDEX idx_usage_created ON usage_log(created_at);
CREATE INDEX idx_usage_item ON usage_log(content_item_id);

-- A script version becomes 'approved' only when its latest script decision is an approval.
CREATE TRIGGER scripts_approval_needs_record BEFORE UPDATE OF status ON scripts
WHEN NEW.status = 'approved' AND OLD.status <> 'approved'
 AND COALESCE((
   SELECT decision FROM approvals
   WHERE entity_type = 'script' AND entity_id = NEW.id
   ORDER BY rowid DESC LIMIT 1), '') <> 'approved'
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: record an approval before marking a script approved');
END;

CREATE TRIGGER scripts_insert_not_approved BEFORE INSERT ON scripts
WHEN NEW.status = 'approved'
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: new script versions start as drafts');
END;

-- Approved versions are frozen. Edits make a new version instead.
CREATE TRIGGER scripts_approved_frozen BEFORE UPDATE OF body ON scripts
WHEN OLD.status = 'approved'
BEGIN
  SELECT RAISE(ABORT, 'An approved script cannot be edited. Make a new version.');
END;
