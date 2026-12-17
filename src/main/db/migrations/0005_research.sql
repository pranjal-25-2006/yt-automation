-- yt automation: Phase 5 (research).
-- Research notes gain a title, the structured JSON from Claude, the sources used and the focus.
-- Ads from the public Meta Ad Library are kept per client so a note can be remade later.
-- Never stored: access tokens, ad snapshot URLs (they carry the token), or anything scraped.

ALTER TABLE research_notes ADD COLUMN title TEXT NOT NULL DEFAULT 'Research note';
ALTER TABLE research_notes ADD COLUMN data TEXT;
ALTER TABLE research_notes ADD COLUMN sources TEXT NOT NULL DEFAULT '{}';
ALTER TABLE research_notes ADD COLUMN focus TEXT;
CREATE INDEX idx_research_client ON research_notes(client_id, created_at);

CREATE TABLE library_ads (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  competitor_id TEXT REFERENCES competitors(id) ON DELETE SET NULL,
  archive_id TEXT NOT NULL,
  page_id TEXT,
  page_name TEXT,
  bodies TEXT NOT NULL DEFAULT '[]',
  titles TEXT NOT NULL DEFAULT '[]',
  descriptions TEXT NOT NULL DEFAULT '[]',
  captions TEXT NOT NULL DEFAULT '[]',
  platforms TEXT NOT NULL DEFAULT '[]',
  languages TEXT NOT NULL DEFAULT '[]',
  started_at TEXT,
  stopped_at TEXT,
  eu_reach INTEGER,
  countries TEXT NOT NULL DEFAULT '[]',
  included INTEGER NOT NULL DEFAULT 1 CHECK (included IN (0, 1)),
  fetched_at TEXT NOT NULL,
  UNIQUE (client_id, archive_id)
);
CREATE INDEX idx_library_ads_client ON library_ads(client_id, fetched_at);
