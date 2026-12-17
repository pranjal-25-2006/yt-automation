-- yt automation: Phase 2 (CRM). Adds notes and due dates, a 'reopened' approval decision,
-- and makes the approval gate look at the LATEST decision, so an item that was approved,
-- then moved back, needs a fresh approval before it can be approved again.

ALTER TABLE content_items ADD COLUMN notes TEXT;
ALTER TABLE content_items ADD COLUMN due_date TEXT;
ALTER TABLE tasks ADD COLUMN notes TEXT;

DROP TRIGGER content_items_approval_needs_record;
DROP INDEX idx_approvals_entity;

CREATE TABLE approvals_new (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('script','video','content_item')),
  entity_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved','changes_requested','reopened')),
  approved_by TEXT NOT NULL,
  comments TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO approvals_new (id, entity_type, entity_id, decision, approved_by, comments, created_at, updated_at)
  SELECT id, entity_type, entity_id, decision, approved_by, comments, created_at, updated_at FROM approvals ORDER BY rowid;
DROP TABLE approvals;
ALTER TABLE approvals_new RENAME TO approvals;
CREATE INDEX idx_approvals_entity ON approvals(entity_type, entity_id);

-- An item can only become 'approved' when its most recent decision is an approval.
CREATE TRIGGER content_items_approval_needs_record BEFORE UPDATE OF status ON content_items
WHEN NEW.status = 'approved' AND OLD.status <> 'approved'
 AND COALESCE((
   SELECT decision FROM approvals
   WHERE entity_type = 'content_item' AND entity_id = NEW.id
   ORDER BY rowid DESC LIMIT 1), '') <> 'approved'
BEGIN
  SELECT RAISE(ABORT, 'APPROVAL_REQUIRED: record an approval before marking approved');
END;

-- Moving an approved item back to an earlier stage voids its approval.
CREATE TRIGGER content_items_reopen AFTER UPDATE OF status ON content_items
WHEN OLD.status = 'approved'
 AND NEW.status IN ('idea','scripting','script_review','editing','video_review')
 AND COALESCE((
   SELECT decision FROM approvals
   WHERE entity_type = 'content_item' AND entity_id = NEW.id
   ORDER BY rowid DESC LIMIT 1), '') = 'approved'
BEGIN
  INSERT INTO approvals (id, entity_type, entity_id, decision, approved_by, comments, created_at, updated_at)
  VALUES (lower(hex(randomblob(16))), 'content_item', NEW.id, 'reopened', 'system',
          'Moved back to ' || NEW.status || ', approval needed again', NEW.updated_at, NEW.updated_at);
END;

CREATE INDEX idx_tasks_due ON tasks(due_date);
CREATE INDEX idx_tasks_linked ON tasks(linked_type, linked_id);
CREATE INDEX idx_briefs_client_deadline ON briefs(client_id, deadline);
CREATE INDEX idx_content_due ON content_items(due_date);
CREATE INDEX idx_refs_client ON refs(client_id);
CREATE INDEX idx_competitors_client ON competitors(client_id);

-- Tasks keep living when what they point at is deleted; they just lose the link.
CREATE TRIGGER tasks_unlink_content AFTER DELETE ON content_items BEGIN
  UPDATE tasks SET linked_type = NULL, linked_id = NULL WHERE linked_type = 'content_item' AND linked_id = OLD.id;
END;
CREATE TRIGGER tasks_unlink_brief AFTER DELETE ON briefs BEGIN
  UPDATE tasks SET linked_type = NULL, linked_id = NULL WHERE linked_type = 'brief' AND linked_id = OLD.id;
END;
