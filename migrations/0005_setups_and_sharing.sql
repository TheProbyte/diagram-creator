-- Ready-made setups: starting points for a room, saved by managers, usable by everyone.
CREATE TABLE setups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  location_id TEXT NOT NULL,
  event_json TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  seats INTEGER NOT NULL DEFAULT 0,
  thumb BLOB,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX setups_room_name ON setups(location_id, name COLLATE NOCASE);

-- Share links. No token = not shared. share_copies: may people make their own copy to change?
ALTER TABLE diagrams ADD COLUMN share_token TEXT;
ALTER TABLE diagrams ADD COLUMN share_copies INTEGER NOT NULL DEFAULT 1;
-- The shared diagram this one was copied from, so opening the same link again finds your copy.
ALTER TABLE diagrams ADD COLUMN copied_from TEXT;
CREATE UNIQUE INDEX diagrams_share ON diagrams(share_token) WHERE share_token IS NOT NULL;
