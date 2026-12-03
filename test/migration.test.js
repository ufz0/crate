import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';

test('a v1 account database is migrated to account-free v7 without losing tracks', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-migration-'));
  const config = loadConfig({ dataDir });
  fs.mkdirSync(dataDir, { recursive: true });

  const legacy = new Database(config.dbFile);
  legacy.pragma('foreign_keys = ON');
  legacy.exec(`
    CREATE TABLE users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL
    );
    CREATE TABLE sessions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash  TEXT NOT NULL UNIQUE,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_agent  TEXT,
      created_at  TEXT NOT NULL,
      expires_at  TEXT NOT NULL
    );
    CREATE TABLE tracks (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      uploader_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title          TEXT NOT NULL,
      artist         TEXT NOT NULL,
      album          TEXT,
      genre          TEXT,
      release_year   INTEGER,
      duration_sec   REAL,
      original_name  TEXT NOT NULL,
      stored_name    TEXT NOT NULL UNIQUE,
      cover_name     TEXT,
      mime_type      TEXT NOT NULL,
      size_bytes     INTEGER NOT NULL,
      sha256         TEXT NOT NULL,
      download_count INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL
    );
    PRAGMA user_version = 1;
  `);
  legacy
    .prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(7, 'legacy_alice', 'scrypt$dummy', '2026-01-01T00:00:00.000Z');
  legacy
    .prepare(
      `INSERT INTO tracks
         (id, uploader_id, title, artist, album, genre, release_year, duration_sec,
          original_name, stored_name, cover_name, mime_type, size_bytes, sha256,
          download_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      3,
      7,
      'Legacy Song',
      'Legacy Artist',
      'Legacy Album',
      'Jazz',
      2020,
      12.5,
      'legacy.mp3',
      'stored-legacy.mp3',
      null,
      'audio/mpeg',
      1234,
      'a'.repeat(64),
      4,
      '2026-01-02T00:00:00.000Z',
    );
  legacy
    .prepare(
      'INSERT INTO sessions (token_hash, user_id, user_agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run('hash', 7, 'test', '2026-01-02T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
  legacy.close();

  let migrated;
  try {
    migrated = openDatabase(config);
    const track = migrated.prepare('SELECT * FROM tracks WHERE id = 3').get();
    assert.ok(track);
    assert.equal(track.title, 'Legacy Song');
    assert.equal(track.uploader_name, 'legacy_alice');
    assert.equal(track.download_count, 4);
    assert.equal(track.original_name, 'legacy.mp3');

    const tables = migrated
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name);
    assert.ok(tables.includes('tracks'));
    assert.ok(tables.includes('track_similarities'));
    assert.ok(tables.includes('ignored_similarities'));
    assert.ok(tables.includes('sets'));
    assert.ok(tables.includes('set_tracks'));
    assert.ok(!tables.includes('users'));
    assert.ok(!tables.includes('sessions'));

    const columns = migrated.pragma('table_info(tracks)').map((column) => column.name);
    assert.ok(columns.includes('uploader_name'));
    assert.ok(columns.includes('bpm'));
    assert.ok(columns.includes('bpm_source'));
    assert.ok(columns.includes('manual_bpm'));
    assert.ok(columns.includes('waveform'));
    assert.ok(columns.includes('fingerprint'));
    assert.ok(columns.includes('fingerprint_source'));
    assert.ok(!columns.includes('uploader_id'));
    assert.equal(track.bpm, null);
    assert.equal(track.bpm_source, null);
    assert.equal(track.manual_bpm, null);
    assert.equal(track.waveform, null);
    assert.equal(track.fingerprint, null);
    assert.equal(track.fingerprint_source, null);
    assert.equal(migrated.pragma('user_version', { simple: true }), 7);
    assert.equal(migrated.pragma('foreign_keys', { simple: true }), 1);
  } finally {
    if (migrated?.open) migrated.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a v2 database gains BPM and fingerprint metadata without losing tracks', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-migration-v2-'));
  const config = loadConfig({ dataDir });
  fs.mkdirSync(dataDir, { recursive: true });

  const legacy = new Database(config.dbFile);
  legacy.exec(`
    CREATE TABLE tracks (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      uploader_name  TEXT,
      title          TEXT NOT NULL,
      artist         TEXT NOT NULL,
      album          TEXT,
      genre          TEXT,
      release_year   INTEGER,
      duration_sec   REAL,
      original_name  TEXT NOT NULL,
      stored_name    TEXT NOT NULL UNIQUE,
      cover_name     TEXT,
      mime_type      TEXT NOT NULL,
      size_bytes     INTEGER NOT NULL,
      sha256         TEXT NOT NULL,
      download_count INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL
    );
    PRAGMA user_version = 2;
  `);
  legacy
    .prepare(
      `INSERT INTO tracks
         (id, uploader_name, title, artist, album, genre, release_year, duration_sec,
          original_name, stored_name, cover_name, mime_type, size_bytes, sha256,
          download_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      9,
      'listener',
      'No BPM Yet',
      'Old Artist',
      'Old Album',
      'House',
      2021,
      180,
      'old.mp3',
      'stored-old.mp3',
      null,
      'audio/mpeg',
      2048,
      'b'.repeat(64),
      2,
      '2026-01-03T00:00:00.000Z',
    );
  legacy.close();

  let migrated;
  try {
    migrated = openDatabase(config);
    const track = migrated.prepare('SELECT * FROM tracks WHERE id = 9').get();
    assert.ok(track);
    assert.equal(track.title, 'No BPM Yet');
    assert.equal(track.bpm, null);

    const columns = migrated.pragma('table_info(tracks)').map((column) => column.name);
    assert.ok(columns.includes('bpm'));
    assert.ok(columns.includes('bpm_source'));
    assert.ok(columns.includes('manual_bpm'));
    assert.ok(columns.includes('waveform'));
    assert.ok(columns.includes('fingerprint'));
    assert.ok(columns.includes('fingerprint_source'));
    const tables = migrated
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    assert.ok(tables.includes('track_similarities'));
    assert.ok(tables.includes('ignored_similarities'));
    assert.ok(tables.includes('sets'));
    assert.ok(tables.includes('set_tracks'));
    assert.equal(migrated.pragma('user_version', { simple: true }), 7);
  } finally {
    if (migrated?.open) migrated.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a v5 database gains the ignored similarity and set tables without losing tracks', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-migration-v5-'));
  const config = loadConfig({ dataDir });
  fs.mkdirSync(dataDir, { recursive: true });

  const seeded = openDatabase(config);
  seeded
    .prepare(
      `INSERT INTO tracks
         (title, artist, original_name, stored_name, mime_type, size_bytes, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'Kept Through v7',
      'Migration Test',
      'v5.wav',
      'v5.wav',
      'audio/wav',
      1024,
      'c'.repeat(64),
      '2026-01-04T00:00:00.000Z',
    );
  seeded.exec('DROP TABLE ignored_similarities');
  seeded.pragma('user_version = 5');
  seeded.close();

  let migrated;
  try {
    migrated = openDatabase(config);
    const track = migrated.prepare('SELECT title FROM tracks').get();
    assert.equal(track.title, 'Kept Through v7');

    const tables = migrated
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    assert.ok(tables.includes('ignored_similarities'));
    assert.ok(tables.includes('sets'));
    assert.ok(tables.includes('set_tracks'));
    assert.equal(migrated.pragma('user_version', { simple: true }), 7);
  } finally {
    if (migrated?.open) migrated.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a v4 database gains fingerprints and the pair table without losing tracks', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-migration-v4-'));
  const config = loadConfig({ dataDir });
  fs.mkdirSync(dataDir, { recursive: true });

  const legacy = new Database(config.dbFile);
  legacy.pragma('foreign_keys = ON');
  legacy.exec(`
    CREATE TABLE tracks (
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
      original_name  TEXT NOT NULL,
      stored_name    TEXT NOT NULL UNIQUE,
      cover_name     TEXT,
      mime_type      TEXT NOT NULL,
      size_bytes     INTEGER NOT NULL,
      sha256         TEXT NOT NULL,
      download_count INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL
    );
    PRAGMA user_version = 4;
  `);
  legacy
    .prepare(
      `INSERT INTO tracks
         (id, uploader_name, title, artist, album, genre, release_year, duration_sec,
          bpm, bpm_source, original_name, stored_name, cover_name, mime_type,
          size_bytes, sha256, download_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      12,
      'listener',
      'Four Already',
      'Stable Artist',
      'Stable Album',
      'Ambient',
      2022,
      240,
      98.5,
      'analyzed',
      'stable.flac',
      'stored-stable.flac',
      null,
      'audio/flac',
      4096,
      'd'.repeat(64),
      7,
      '2026-01-04T00:00:00.000Z',
    );
  legacy.close();

  let migrated;
  try {
    migrated = openDatabase(config);
    const track = migrated.prepare('SELECT * FROM tracks WHERE id = 12').get();
    assert.ok(track);
    assert.equal(track.title, 'Four Already');
    assert.equal(track.bpm, 98.5);
    assert.equal(track.bpm_source, 'analyzed');
    assert.equal(track.waveform, null);
    assert.equal(track.fingerprint, null);
    assert.equal(track.fingerprint_source, null);

    const columns = migrated.pragma('table_info(tracks)').map((column) => column.name);
    assert.ok(columns.includes('manual_bpm'));
    assert.ok(columns.includes('waveform'));
    assert.ok(columns.includes('fingerprint'));
    assert.ok(columns.includes('fingerprint_source'));

    const tables = migrated
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    assert.ok(tables.includes('sets'));
    assert.ok(tables.includes('set_tracks'));

    const similarityColumns = migrated
      .pragma('table_info(track_similarities)')
      .map((column) => column.name);
    assert.deepEqual(similarityColumns, ['track_a', 'track_b', 'score']);

    const ignoredColumns = migrated
      .pragma('table_info(ignored_similarities)')
      .map((column) => column.name);
    assert.deepEqual(ignoredColumns, ['track_a', 'track_b', 'created_at']);
    assert.equal(migrated.pragma('user_version', { simple: true }), 7);
    assert.equal(migrated.pragma('foreign_keys', { simple: true }), 1);
  } finally {
    if (migrated?.open) migrated.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
