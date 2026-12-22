-- Bugs, ideas and wrong measurements people send in. Managers read them on the Reports page.
CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bug', 'idea', 'measurement')),
  location_id TEXT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE INDEX reports_created ON reports(done_at, created_at);
