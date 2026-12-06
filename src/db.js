const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
const db = new Database(path.join(config.dataDir, 'library.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  folder_mode TEXT NOT NULL DEFAULT 'albums',   -- albums | dates | flat
  in_timeline INTEGER NOT NULL DEFAULT 1,
  writable INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,          -- higher = preferred copy when resolving duplicates
  last_scan TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,                       -- '' = source root
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  direct_count INTEGER NOT NULL DEFAULT 0,
  total_count INTEGER NOT NULL DEFAULT 0,
  cover_id INTEGER,
  min_date TEXT,
  max_date TEXT,
  seen INTEGER NOT NULL DEFAULT 0,
  UNIQUE (source_id, rel_path)
);

CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
  rel_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  ext TEXT NOT NULL,
  type TEXT NOT NULL,                           -- image | video
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  taken_at TEXT,                                -- local time, 'YYYY-MM-DDTHH:MM:SS'
  width INTEGER, height INTEGER,
  duration REAL,
  camera TEXT, lens TEXT, exposure TEXT,
  lat REAL, lng REAL,
  sha256 TEXT,
  phash TEXT,
  thumb_ok INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',            -- ok | trashed
  favorite INTEGER NOT NULL DEFAULT 0,
  trash_path TEXT,
  trashed_at TEXT,
  seen INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (source_id, rel_path)
);
CREATE INDEX IF NOT EXISTS media_timeline ON media(status, taken_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS media_folder ON media(folder_id, taken_at);
CREATE INDEX IF NOT EXISTS media_size ON media(size);
CREATE INDEX IF NOT EXISTS media_sha ON media(sha256);

CREATE TABLE IF NOT EXISTS dismissed_pairs (
  a INTEGER NOT NULL, b INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
`);

module.exports = db;
