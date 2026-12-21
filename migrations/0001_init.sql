-- Users and sessions
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'manager')),
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Diagrams: fully editable structured data, never only a flat image.
CREATE TABLE diagrams (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  location_id TEXT NOT NULL,
  event_json TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  event_date TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  thumb BLOB,
  thumb_version INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX diagrams_owner ON diagrams(owner_id, updated_at DESC);

-- Shared per-room configuration (map crop, scale, restricted areas, image).
CREATE TABLE room_configs (
  location_id TEXT PRIMARY KEY,
  config_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  seeded INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

-- Room-specific resource definitions. Each room has its own independent copies.
CREATE TABLE resources (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX resources_location ON resources(location_id, sort);

-- Named calibration snapshots of a room's configuration + resources.
CREATE TABLE room_snapshots (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL,
  name TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT
);
CREATE INDEX room_snapshots_location ON room_snapshots(location_id, created_at DESC);
