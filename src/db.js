import Database from 'better-sqlite3';

const CURRENT_VERSION = 7;

const TRACK_COLUMNS = `(
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    uploader_name  TEXT,
    title          TEXT NOT NULL,
    artist         TEXT NOT NULL,
    album          TEXT,
    genre          TEXT,
    release_year   INTEGER,
    duration_sec   REAL,
    bpm            REAL,
    bpm_source     TEXT,
    manual_bpm     REAL,
    waveform       TEXT,
    fingerprint    TEXT,
    fingerprint_source TEXT,
    original_name  TEXT NOT NULL,
    stored_name    TEXT NOT NULL UNIQUE,
    cover_name     TEXT,
    mime_type      TEXT NOT NULL,
    size_bytes     INTEGER NOT NULL,
    sha256         TEXT NOT NULL,
    download_count INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL
  )`;

const TRACKS_TABLE = `CREATE TABLE IF NOT EXISTS tracks ${TRACK_COLUMNS};`;
const TRACKS_V2_TABLE = `CREATE TABLE IF NOT EXISTS tracks_v2 ${TRACK_COLUMNS};`;

const INDEXES = `
  CREATE INDEX IF NOT EXISTS tracks_created_at ON tracks(created_at DESC);
  CREATE INDEX IF NOT EXISTS tracks_sha256 ON tracks(sha256);
`;

const SIMILARITIES_TABLE = `
  CREATE TABLE IF NOT EXISTS track_similarities (
    track_a INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    track_b INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    score   REAL NOT NULL,
    PRIMARY KEY (track_a, track_b),
    CHECK (track_a < track_b)
  );
  CREATE INDEX IF NOT EXISTS track_similarities_score
    ON track_similarities(score DESC);
`;

const IGNORED_SIMILARITIES_TABLE = `
  CREATE TABLE IF NOT EXISTS ignored_similarities (
    track_a    INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    track_b    INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (track_a, track_b),
    CHECK (track_a < track_b)
  );
`;

const SETS_TABLE = `
  CREATE TABLE IF NOT EXISTS sets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS set_tracks (
    set_id   INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    added_at TEXT NOT NULL,
    PRIMARY KEY (set_id, track_id)
  );
  CREATE INDEX IF NOT EXISTS set_tracks_set_position
    ON set_tracks(set_id, position);
  CREATE INDEX IF NOT EXISTS set_tracks_track
    ON set_tracks(track_id);
`;

function tableExists(db, name) {
  return Boolean(
    db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name),
  );
}

function columnNames(db, table) {
  return db.pragma(`table_info(${table})`).map((column) => column.name);
}

function migrateFromAccounts(db) {
  const hasUsers = tableExists(db, 'users');
  const uploaderSelect = hasUsers
    ? 'u.username'
    : 'NULL';
  const joinUsers = hasUsers ? 'LEFT JOIN users u ON u.id = t.uploader_id' : '';
  const sourceColumns = new Set(columnNames(db, 'tracks'));
  // Older v1 variants may already carry some of the analysis columns. Copy
  // whatever is present; prepareSchema adds the rest afterwards.
  const optionalColumns = [
    'bpm',
    'bpm_source',
    'manual_bpm',
    'waveform',
    'fingerprint',
    'fingerprint_source',
  ].filter((column) => sourceColumns.has(column));

  const targetColumns = [
    'id',
    'uploader_name',
    'title',
    'artist',
    'album',
    'genre',
    'release_year',
    'duration_sec',
    'original_name',
    'stored_name',
    'cover_name',
    'mime_type',
    'size_bytes',
    'sha256',
    'download_count',
    'created_at',
    ...optionalColumns,
  ];
  const selectColumns = [
    't.id',
    uploaderSelect,
    't.title',
    't.artist',
    't.album',
    't.genre',
    't.release_year',
    't.duration_sec',
    't.original_name',
    't.stored_name',
    't.cover_name',
    't.mime_type',
    't.size_bytes',
    't.sha256',
    't.download_count',
    't.created_at',
    ...optionalColumns.map((column) => `t.${column}`),
  ];

  const wasForeignKeys = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec('DROP TABLE IF EXISTS tracks_v2');
    db.exec(TRACKS_V2_TABLE);
    db.exec(`
      INSERT INTO tracks_v2
        (${targetColumns.join(', ')})
      SELECT ${selectColumns.join(', ')}
        FROM tracks t
        ${joinUsers}
    `);
    db.exec('DROP TABLE tracks');
    db.exec('ALTER TABLE tracks_v2 RENAME TO tracks');
    db.exec(INDEXES);
    db.exec('DROP TABLE IF EXISTS sessions');
    db.exec('DROP TABLE IF EXISTS users');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.pragma(`foreign_keys = ${wasForeignKeys ? 'ON' : 'OFF'}`);
  }
}

/**
 * Crate v1 had accounts. v2 keeps the music and turns uploader usernames into
 * optional display names, then drops the users and sessions tables.
 */
function prepareSchema(db) {
  const hasTracks = tableExists(db, 'tracks');

  if (!hasTracks) {
    db.exec(TRACKS_TABLE);
    db.exec(INDEXES);
    db.exec('DROP TABLE IF EXISTS sessions');
    db.exec('DROP TABLE IF EXISTS users');
  } else {
    const columns = columnNames(db, 'tracks');
    if (columns.includes('uploader_id')) {
      migrateFromAccounts(db);
    } else {
      db.exec(TRACKS_TABLE);
      db.exec(INDEXES);
      db.exec('DROP TABLE IF EXISTS sessions');
      db.exec('DROP TABLE IF EXISTS users');
    }
  }

  // v3 added BPM; v4 records whether it came from audio analysis; v5 adds the
  // waveform display data, the similarity fingerprint, and the pair table;
  // v6 remembers pairs the visitor chose to hide from Similar; v7 adds manual
  // BPM overrides and the DJ set tables.
  const finalColumns = columnNames(db, 'tracks');
  if (!finalColumns.includes('bpm')) {
    db.exec('ALTER TABLE tracks ADD COLUMN bpm REAL');
  }
  if (!finalColumns.includes('bpm_source')) {
    db.exec('ALTER TABLE tracks ADD COLUMN bpm_source TEXT');
  }
  if (!finalColumns.includes('manual_bpm')) {
    db.exec('ALTER TABLE tracks ADD COLUMN manual_bpm REAL');
  }
  if (!finalColumns.includes('waveform')) {
    db.exec('ALTER TABLE tracks ADD COLUMN waveform TEXT');
  }
  if (!finalColumns.includes('fingerprint')) {
    db.exec('ALTER TABLE tracks ADD COLUMN fingerprint TEXT');
  }
  if (!finalColumns.includes('fingerprint_source')) {
    db.exec('ALTER TABLE tracks ADD COLUMN fingerprint_source TEXT');
  }
  db.exec(SIMILARITIES_TABLE);
  db.exec(IGNORED_SIMILARITIES_TABLE);
  db.exec(SETS_TABLE);
  db.pragma(`user_version = ${CURRENT_VERSION}`);
}

export function openDatabase(config) {
  const db = new Database(config.dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');

  prepareSchema(db);

  db.pragma('foreign_keys = ON');
  return db;
}
