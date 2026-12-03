import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import multer from 'multer';
import { ZipArchive } from 'archiver';
import {
  contentDisposition,
  coverMimeType,
  extensionOf,
  hashFile,
  looksLikeAudio,
  mimeForExtension,
  readAudioMetadata,
  safeAudioMimeType,
  safeDownloadName,
  SUPPORTED_EXTENSIONS,
} from '../audio.js';
import { normalizeBpm, queueBpmDetection } from '../bpm.js';
import { analyzeFingerprint } from '../fingerprint.js';
import { exactMergePlan, mergeExactMatches, mergeTrackPair } from '../merge.js';
import { setFolderName, setTrackFileName, setZipName } from '../sets.js';
import { ignoreSimilarityPair, updateSimilaritiesForTrack } from '../similarity.js';
import { HttpError, notFound } from '../errors.js';
import { cleanText, isValidCsrf } from '../security.js';

const SORT_OPTIONS = {
  newest: 't.created_at DESC, t.id DESC',
  oldest: 't.created_at ASC, t.id ASC',
  title: 't.title COLLATE NOCASE ASC, t.id DESC',
  artist: 't.artist COLLATE NOCASE ASC, t.title COLLATE NOCASE ASC',
  downloads: 't.download_count DESC, t.created_at DESC',
};

const SORT_LABELS = {
  newest: 'Newest',
  oldest: 'Oldest',
  title: 'Title',
  artist: 'Artist',
  downloads: 'Most downloaded',
};

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100, 150, 300, 500];

// Bound the ZIP response and the IN (...) placeholders. Requests above it are
// rejected instead of silently dropping part of the selection.
const MAX_BULK_DOWNLOAD_TRACKS = 200;
const MAX_SET_NAME_LENGTH = 120;
const SET_LIBRARY_PAGE_SIZE = 50;

const CHUNK_ID_RE = /^[a-f0-9-]{36}$/;

function parseId(raw) {
  if (!/^\d{1,12}$/.test(String(raw ?? ''))) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parsePage(raw) {
  if (!/^\d{1,6}$/.test(String(raw ?? ''))) return 1;
  return Math.max(1, Number(raw));
}

function pageSizeOptionsFor(config) {
  return [...new Set([config.pageSize, ...PAGE_SIZE_OPTIONS])].sort((a, b) => a - b);
}

/**
 * Rebuild the list URL a track page was opened from. Only known values are
 * copied, so no raw query string is ever reflected. Invalid values and the
 * default sort/page are dropped; a track page without list params points
 * back to the library root.
 */
function listBackHref(query, config) {
  const params = new URLSearchParams();

  const searchQuery = cleanText(query.q, 100);
  if (searchQuery) params.set('q', searchQuery);

  const sort = query.sort;
  if (Object.hasOwn(SORT_OPTIONS, sort) && sort !== 'newest') {
    params.set('sort', sort);
  }

  const perPage = Number(query.per_page);
  if (pageSizeOptionsFor(config).includes(perPage)) {
    params.set('per_page', String(perPage));
  }

  const page = parsePage(query.page);
  if (page > 1) params.set('page', String(page));

  const search = params.toString();
  return search ? `/?${search}` : '/';
}

/**
 * Parse a single-range "bytes=" header. Returns null when no range was
 * requested, false when the range is malformed or unsatisfiable, or
 * {start, end} for a valid inclusive byte range.
 */
function parseByteRange(header, size) {
  if (typeof header !== 'string' || !header.trim()) return null;
  if (size <= 0) return false;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return false;

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return false;

  let start;
  let end;
  if (rawStart === '') {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return false;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return false;
    if (start > end || start >= size) return false;
  }

  if (start < 0 || end >= size) return false;
  return { start, end };
}

async function readFirstBytes(filePath, length = 16) {
  const handle = await fsp.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function wantsJson(req) {
  return String(req.get('accept') ?? '').includes('application/json');
}

function uploadFailure(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requireCsrf(req) {
  if (!isValidCsrf(req)) {
    throw new HttpError(403, 'Your security token was missing or expired.', {
      title: 'Request expired',
      hint: 'Go back, reload the page and try again.',
    });
  }
}

/** Blank clears a manual override; otherwise accept 20–300 BPM. */
function parseManualBpm(raw) {
  const value = String(raw ?? '').trim();
  if (value === '') return null;
  if (!/^\d{1,3}(?:[.,]\d{1,2})?$/.test(value)) {
    throw new HttpError(400, 'Enter a BPM between 20 and 300.', {
      title: 'Invalid BPM',
    });
  }
  const bpm = Math.round(Number(value.replace(',', '.')) * 10) / 10;
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
    throw new HttpError(400, 'Enter a BPM between 20 and 300.', {
      title: 'Invalid BPM',
    });
  }
  return bpm;
}

function setRedirectPath(setId, values = {}) {
  const params = new URLSearchParams();
  const query = cleanText(values.q, 100);
  if (query) params.set('q', query);
  const page = parsePage(values.page);
  if (page > 1) params.set('page', String(page));
  const search = params.toString();
  return `/sets/${setId}${search ? `?${search}` : ''}`;
}

async function removeTempFiles(files) {
  await Promise.all(
    (files ?? []).map((file) =>
      file?.path ? fsp.rm(file.path, { force: true }).catch(() => {}) : null,
    ),
  );
}

function uniqueArchiveName(rawName, usedNames) {
  const safe = safeDownloadName(rawName || 'track');
  const extension = path.extname(safe).slice(0, 10);
  const base = (path.basename(safe, extension) || 'track').slice(0, 170);
  let candidate = `${base}${extension}`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base} (${counter})${extension}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

export function createTracksRouter({ db, config }) {
  const router = express.Router();

  const selectTrack = db.prepare('SELECT * FROM tracks WHERE id = ?');

  function renderUpload(res, { status = 400, error = null, values = {} } = {}) {
    const maxUploadMb = Math.max(1, Math.round(config.maxUploadBytes / 1024 / 1024));
    return res.status(status).render('upload', {
      title: 'Upload music',
      error,
      values,
      maxUploadMb,
      maxFiles: config.maxFilesPerUpload,
      chunkSizeBytes: config.chunkSizeBytes,
      supported: SUPPORTED_EXTENSIONS,
    });
  }

  /* ---------------------------------------------------------------- */
  /* Library                                                          */
  /* ---------------------------------------------------------------- */

  router.get('/', (req, res) => {
    const query = cleanText(req.query.q, 100);
    const sort = Object.hasOwn(SORT_OPTIONS, req.query.sort) ? req.query.sort : 'newest';
    let page = parsePage(req.query.page);
    const requestedPage = page;
    const pageSizeOptions = pageSizeOptionsFor(config);
    const requestedPageSize = Number(req.query.per_page);
    const pageSize = pageSizeOptions.includes(requestedPageSize)
      ? requestedPageSize
      : config.pageSize;

    const where = query
      ? `WHERE instr(lower(t.title), lower(?)) > 0
            OR instr(lower(t.artist), lower(?)) > 0
            OR instr(lower(COALESCE(t.album, '')), lower(?)) > 0
            OR instr(lower(COALESCE(t.uploader_name, '')), lower(?)) > 0`
      : '';
    const filterArgs = query ? [query, query, query, query] : [];

    const total = db
      .prepare(`SELECT COUNT(*) AS count FROM tracks t ${where}`)
      .get(...filterArgs).count;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(page, totalPages);
    const offset = (page - 1) * pageSize;

    const tracks = db
      .prepare(
        `SELECT t.id, t.title, t.artist, t.album, t.genre, t.release_year,
                t.duration_sec, t.original_name, t.mime_type, t.size_bytes,
                t.cover_name, t.uploader_name, t.download_count, t.created_at
           FROM tracks t
         ${where}
         ORDER BY ${SORT_OPTIONS[sort]}
         LIMIT ? OFFSET ?`,
      )
      .all(...filterArgs, pageSize, offset);

    const library = db
      .prepare(
        `SELECT COUNT(*) AS track_count,
                COALESCE(SUM(size_bytes), 0) AS total_bytes,
                COALESCE(SUM(download_count), 0) AS total_downloads
           FROM tracks`,
      )
      .get();

    res.render('index', {
      title: 'Library',
      tracks,
      query,
      sort,
      sortOptions: SORT_LABELS,
      page,
      requestedPage,
      totalPages,
      total,
      pageSize,
      pageSizeOptions,
      library,
      bulkDownloadLimit: MAX_BULK_DOWNLOAD_TRACKS,
    });
  });

  /* ---------------------------------------------------------------- */
  /* Sets                                                              */
  /* ---------------------------------------------------------------- */

  const selectSet = db.prepare('SELECT * FROM sets WHERE id = ?');
  const setTrackQuery = `
    SELECT t.id, t.title, t.artist, t.album, t.genre, t.duration_sec,
           t.bpm, t.bpm_source, t.manual_bpm, t.original_name, t.stored_name,
           t.mime_type, t.size_bytes, t.cover_name, st.position AS added_position
      FROM set_tracks st
      JOIN tracks t ON t.id = st.track_id
     WHERE st.set_id = ?
     ORDER BY (COALESCE(t.manual_bpm, t.bpm) IS NULL) ASC,
              COALESCE(t.manual_bpm, t.bpm) ASC,
              st.position ASC,
              t.id ASC`;

  function setTracks(setId) {
    return db
      .prepare(setTrackQuery)
      .all(setId)
      .map((track, index) => ({
        ...track,
        order: index + 1,
        effectiveBpm: track.manual_bpm ?? track.bpm,
      }));
  }

  function pendingSetBpmCount(setId) {
    return db
      .prepare(
        `SELECT COUNT(*) AS count
           FROM set_tracks st
           JOIN tracks t ON t.id = st.track_id
          WHERE st.set_id = ?
            AND t.manual_bpm IS NULL
            AND t.bpm_source IS NULL`,
      )
      .get(setId).count;
  }

  function setLibraryPage(setId, rawQuery, rawPage) {
    const query = cleanText(rawQuery, 100);
    const pageSize = SET_LIBRARY_PAGE_SIZE;
    const where = query
      ? `WHERE instr(lower(t.title), lower(?)) > 0
            OR instr(lower(t.artist), lower(?)) > 0
            OR instr(lower(COALESCE(t.album, '')), lower(?)) > 0`
      : '';
    const filterArgs = query ? [query, query, query] : [];
    const total = db
      .prepare(`SELECT COUNT(*) AS count FROM tracks t ${where}`)
      .get(...filterArgs).count;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(parsePage(rawPage), totalPages);
    const offset = (page - 1) * pageSize;
    const rows = db
      .prepare(
        `SELECT t.id, t.title, t.artist, t.album, t.bpm, t.bpm_source,
                t.manual_bpm, t.original_name, t.size_bytes
           FROM tracks t
         ${where}
         ORDER BY t.created_at DESC, t.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...filterArgs, pageSize, offset);
    const memberIds = new Set(
      db
        .prepare('SELECT track_id FROM set_tracks WHERE set_id = ?')
        .all(setId)
        .map((row) => row.track_id),
    );

    return {
      tracks: rows.map((track) => ({
        ...track,
        inSet: memberIds.has(track.id),
        effectiveBpm: track.manual_bpm ?? track.bpm,
      })),
      query,
      page,
      total,
      totalPages,
      pageSize,
    };
  }

  router.get('/sets', (_req, res) => {
    const sets = db
      .prepare(
        `SELECT s.id, s.name, s.created_at, s.updated_at,
                COUNT(st.track_id) AS track_count,
                COALESCE(SUM(t.size_bytes), 0) AS total_bytes
           FROM sets s
           LEFT JOIN set_tracks st ON st.set_id = s.id
           LEFT JOIN tracks t ON t.id = st.track_id
          GROUP BY s.id
          ORDER BY s.updated_at DESC, s.id DESC`,
      )
      .all();

    res.render('sets', {
      title: 'Sets',
      sets,
    });
  });

  router.post('/sets', (req, res) => {
    requireCsrf(req);
    const name = cleanText(req.body?.name, MAX_SET_NAME_LENGTH);
    if (!name) {
      throw new HttpError(400, 'Give the set a name.', { title: 'Name required' });
    }
    const now = new Date().toISOString();
    const result = db
      .prepare('INSERT INTO sets (name, created_at, updated_at) VALUES (?, ?, ?)')
      .run(name, now, now);
    return res.redirect(`/sets/${Number(result.lastInsertRowid)}`);
  });

  router.get('/sets/:id', (req, res, next) => {
    const setId = parseId(req.params.id);
    if (!setId) return next(notFound('That set does not exist.'));
    const set = selectSet.get(setId);
    if (!set) return next(notFound('That set does not exist.'));

    const items = setTracks(setId);
    const library = setLibraryPage(setId, req.query.q, req.query.page);
    const libraryCount = db.prepare('SELECT COUNT(*) AS count FROM tracks').get().count;
    return res.render('set', {
      title: set.name,
      set,
      items,
      totalBytes: items.reduce((total, track) => total + track.size_bytes, 0),
      pendingBpm: pendingSetBpmCount(setId),
      libraryCount,
      library,
      libraryQuery: library.query,
      libraryPage: library.page,
      libraryTotal: library.total,
      libraryTotalPages: library.totalPages,
    });
  });

  router.post('/sets/:id/rename', (req, res, next) => {
    requireCsrf(req);
    const setId = parseId(req.params.id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));

    const name = cleanText(req.body?.name, MAX_SET_NAME_LENGTH);
    if (!name) {
      throw new HttpError(400, 'Give the set a name.', { title: 'Name required' });
    }
    db.prepare('UPDATE sets SET name = ?, updated_at = ? WHERE id = ?').run(
      name,
      new Date().toISOString(),
      setId,
    );
    return res.redirect(`/sets/${setId}`);
  });

  router.post('/sets/:id/tracks', (req, res, next) => {
    requireCsrf(req);
    const setId = parseId(req.params.id);
    const trackId = parseId(req.body?.track_id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));
    if (!trackId) return next(notFound('That track does not exist.'));

    const track = db
      .prepare('SELECT id, bpm_source, manual_bpm FROM tracks WHERE id = ?')
      .get(trackId);
    if (!track) return next(notFound('That track does not exist.'));

    const now = new Date().toISOString();
    db.transaction(() => {
      const nextPosition = db
        .prepare(
          'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM set_tracks WHERE set_id = ?',
        )
        .get(setId).next;
      const result = db
        .prepare(
          `INSERT OR IGNORE INTO set_tracks (set_id, track_id, position, added_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(setId, trackId, nextPosition, now);
      if (result.changes > 0) {
        db.prepare('UPDATE sets SET updated_at = ? WHERE id = ?').run(now, setId);
      }
    })();

    if (track.manual_bpm == null && track.bpm_source == null) {
      queueBpmDetection(db, config, trackId);
    }
    return res.redirect(setRedirectPath(setId, req.body));
  });

  router.post('/sets/:id/tracks/all', (req, res, next) => {
    requireCsrf(req);
    const setId = parseId(req.params.id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));

    const now = new Date().toISOString();
    const added = db.transaction(() => {
      const existing = new Set(
        db
          .prepare('SELECT track_id FROM set_tracks WHERE set_id = ?')
          .all(setId)
          .map((row) => row.track_id),
      );
      const tracks = db
        .prepare(
          `SELECT id, bpm_source, manual_bpm FROM tracks ORDER BY created_at ASC, id ASC`,
        )
        .all();
      let position = db
        .prepare('SELECT COALESCE(MAX(position), 0) AS position FROM set_tracks WHERE set_id = ?')
        .get(setId).position;
      const insert = db.prepare(
        `INSERT OR IGNORE INTO set_tracks (set_id, track_id, position, added_at)
         VALUES (?, ?, ?, ?)`,
      );
      const inserted = [];
      for (const track of tracks) {
        if (existing.has(track.id)) continue;
        position += 1;
        const result = insert.run(setId, track.id, position, now);
        if (result.changes > 0) {
          inserted.push(track);
        }
      }
      if (inserted.length > 0) {
        db.prepare('UPDATE sets SET updated_at = ? WHERE id = ?').run(now, setId);
      }
      return inserted;
    })();

    for (const track of added) {
      if (track.manual_bpm == null && track.bpm_source == null) {
        queueBpmDetection(db, config, track.id);
      }
    }
    return res.redirect(setRedirectPath(setId, req.body));
  });

  router.post('/sets/:id/remove', (req, res, next) => {
    requireCsrf(req);
    const setId = parseId(req.params.id);
    const trackId = parseId(req.body?.track_id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));

    const result = db
      .prepare('DELETE FROM set_tracks WHERE set_id = ? AND track_id = ?')
      .run(setId, trackId ?? -1);
    if (result.changes > 0) {
      db.prepare('UPDATE sets SET updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        setId,
      );
    }
    return res.redirect(setRedirectPath(setId, req.body));
  });

  router.post('/sets/:id/bpm', (req, res, next) => {
    requireCsrf(req);
    const setId = parseId(req.params.id);
    const trackId = parseId(req.body?.track_id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));

    const member = db
      .prepare('SELECT 1 AS found FROM set_tracks WHERE set_id = ? AND track_id = ?')
      .get(setId, trackId ?? -1);
    if (!member) return next(notFound('That track is not in this set.'));

    const manualBpm = parseManualBpm(req.body?.bpm);
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('UPDATE tracks SET manual_bpm = ? WHERE id = ?').run(manualBpm, trackId);
      db.prepare('UPDATE sets SET updated_at = ? WHERE id = ?').run(now, setId);
    })();

    if (manualBpm == null) {
      const track = db
        .prepare('SELECT bpm_source FROM tracks WHERE id = ?')
        .get(trackId);
      if (track?.bpm_source == null) queueBpmDetection(db, config, trackId);
    }
    return res.redirect(`/sets/${setId}`);
  });

  router.post('/sets/:id/delete', (req, res, next) => {
    requireCsrf(req);
    if (req.body?.confirm !== 'yes') {
      throw new HttpError(400, 'Confirm this action before continuing.', {
        title: 'Action not confirmed',
      });
    }
    const setId = parseId(req.params.id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));
    db.prepare('DELETE FROM sets WHERE id = ?').run(setId);
    return res.redirect('/sets');
  });

  router.get('/sets/:id/status', (req, res, next) => {
    const setId = parseId(req.params.id);
    if (!setId) return next(notFound('That set does not exist.'));
    if (!selectSet.get(setId)) return next(notFound('That set does not exist.'));
    return res.json({ ok: true, pending: pendingSetBpmCount(setId) });
  });

  router.get('/sets/:id/download', (req, res, next) => {
    const setId = parseId(req.params.id);
    if (!setId) return next(notFound('That set does not exist.'));
    const set = selectSet.get(setId);
    if (!set) return next(notFound('That set does not exist.'));

    const folder = setFolderName(set.name);
    const entries = [];
    const trackIds = [];
    for (const track of setTracks(setId)) {
      const filePath = path.join(config.uploadsDir, track.stored_name);
      if (path.dirname(filePath) !== config.uploadsDir || !fs.existsSync(filePath)) {
        continue;
      }
      entries.push({
        path: filePath,
        name: `${folder}/${setTrackFileName(
          entries.length + 1,
          track.effectiveBpm,
          track.artist,
          track.title,
          track.original_name,
          track.stored_name,
        )}`,
      });
      trackIds.push(track.id);
    }

    if (entries.length === 0) {
      return next(notFound('None of the files in this set are available.'));
    }

    return streamZip(req, res, next, {
      entries,
      archiveName: setZipName(set.name),
      trackIds,
    });
  });

  /* ---------------------------------------------------------------- */
  /* Similar tracks                                                   */
  /* ---------------------------------------------------------------- */

  router.get('/similar', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT s.score,
                a.id AS a_id, a.title AS a_title, a.artist AS a_artist,
                a.cover_name AS a_cover, a.waveform AS a_waveform,
                b.id AS b_id, b.title AS b_title, b.artist AS b_artist,
                b.cover_name AS b_cover, b.waveform AS b_waveform
           FROM track_similarities s
           JOIN tracks a ON a.id = s.track_a
           JOIN tracks b ON b.id = s.track_b
          WHERE NOT EXISTS (
                SELECT 1 FROM ignored_similarities i
                 WHERE i.track_a = s.track_a AND i.track_b = s.track_b
              )
          ORDER BY s.score DESC, a.id ASC, b.id ASC`,
      )
      .all();

    const exact = exactMergePlan(db);
    res.render('similar', {
      title: 'Similar',
      exactPairCount: exact.pairCount,
      exactRemovalCount: exact.removals,
      pairs: rows.map((row) => ({
        score: row.score,
        a: {
          id: row.a_id,
          title: row.a_title,
          artist: row.a_artist,
          cover_name: row.a_cover,
          waveform: row.a_waveform,
        },
        b: {
          id: row.b_id,
          title: row.b_title,
          artist: row.b_artist,
          cover_name: row.b_cover,
          waveform: row.b_waveform,
        },
      })),
    });
  });

  function requireConfirmedAction(req) {
    if (!isValidCsrf(req)) {
      throw new HttpError(403, 'Your security token was missing or expired.', {
        title: 'Request expired',
        hint: 'Go back, reload the page and try again.',
      });
    }
    if (req.body?.confirm !== 'yes') {
      throw new HttpError(400, 'Confirm this action before continuing.', {
        title: 'Action not confirmed',
      });
    }
  }

  router.post('/similar/merge', async (req, res) => {
    requireConfirmedAction(req);

    const idA = parseId(req.body?.track_a);
    const idB = parseId(req.body?.track_b);
    if (!idA || !idB || idA === idB) {
      throw new HttpError(400, 'Choose two different tracks to merge.', {
        title: 'Nothing to merge',
      });
    }

    const [trackA, trackB] = idA < idB ? [idA, idB] : [idB, idA];
    const pair = db
      .prepare(
        'SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?',
      )
      .get(trackA, trackB);
    if (!pair) {
      throw new HttpError(409, 'Those tracks are no longer a similar pair.', {
        title: 'Nothing to merge',
      });
    }

    await mergeTrackPair(db, config, trackA, trackB);
    return res.redirect('/similar?notice=merged');
  });

  router.post('/similar/merge-all', async (req, res) => {
    requireConfirmedAction(req);
    const removed = await mergeExactMatches(db, config);
    return res.redirect(
      removed > 0 ? '/similar?notice=merged-all' : '/similar?notice=no-exact-matches',
    );
  });

  router.post('/similar/ignore', async (req, res) => {
    requireConfirmedAction(req);

    const idA = parseId(req.body?.track_a);
    const idB = parseId(req.body?.track_b);
    if (!idA || !idB || idA === idB) {
      throw new HttpError(400, 'Choose two different tracks.', {
        title: 'Nothing to hide',
      });
    }

    const [trackA, trackB] = idA < idB ? [idA, idB] : [idB, idA];
    const pair = db
      .prepare(
        'SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?',
      )
      .get(trackA, trackB);
    if (!pair) {
      throw new HttpError(409, 'Those tracks are no longer a similar pair.', {
        title: 'Nothing to hide',
      });
    }

    ignoreSimilarityPair(db, trackA, trackB);
    return res.redirect('/similar?notice=ignored');
  });

  /* ---------------------------------------------------------------- */
  /* Upload                                                           */
  /* ---------------------------------------------------------------- */

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.tmpDir),
    filename: (_req, _file, cb) => cb(null, `${crypto.randomUUID()}.upload`),
  });

  const upload = multer({
    storage,
    limits: {
      fileSize: config.maxUploadBytes,
      files: config.maxFilesPerUpload,
      fields: 16,
      fieldSize: 20_000,
      parts: config.maxFilesPerUpload + 20,
    },
    fileFilter(req, file, cb) {
      if (!isValidCsrf(req)) {
        const error = new Error('Your security token was missing or expired.');
        error.status = 403;
        error.title = 'Request expired';
        error.hint = 'Go back, reload the page and try again.';
        return cb(error);
      }
      const ext = extensionOf(file.originalname);
      if (!SUPPORTED_EXTENSIONS.includes(ext)) {
        const error = new Error('Unsupported file type.');
        error.code = 'UNSUPPORTED_AUDIO';
        return cb(error);
      }
      return cb(null, true);
    },
  });

  const chunkUpload = multer({
    storage,
    limits: {
      fileSize: config.chunkSizeBytes,
      files: 1,
      fields: 8,
      fieldSize: 4_096,
      parts: 12,
    },
    fileFilter(req, _file, cb) {
      if (!isValidCsrf(req)) {
        const error = new Error('Your security token was missing or expired.');
        error.status = 403;
        return cb(error);
      }
      return cb(null, true);
    },
  });

  const completingUploads = new Set();

  function chunkUploadSingle(req, res, next) {
    chunkUpload.single('chunk')(req, res, (error) => {
      if (!error) return next();
      if (req.file?.path) fsp.rm(req.file.path, { force: true }).catch(() => {});
      if (error.status === 403) {
        return res.status(403).json({
          ok: false,
          error: 'Your security token was missing or expired. Reload the page and try again.',
        });
      }
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false,
          error: 'This upload chunk is larger than the server chunk limit.',
        });
      }
      return res.status(400).json({ ok: false, error: 'The upload chunk could not be read.' });
    });
  }

  function manifestPath(uploadId) {
    return path.join(config.chunksDir, uploadId, 'manifest.json');
  }

  async function readChunkManifest(uploadId) {
    if (!CHUNK_ID_RE.test(uploadId)) return null;
    try {
      const manifest = JSON.parse(await fsp.readFile(manifestPath(uploadId), 'utf8'));
      if (
        !manifest ||
        typeof manifest !== 'object' ||
        typeof manifest.filename !== 'string' ||
        manifest.filename.length === 0 ||
        manifest.filename.length > 200 ||
        manifest.id !== uploadId ||
        !Number.isSafeInteger(manifest.size) ||
        !Number.isSafeInteger(manifest.chunkSize) ||
        !Number.isSafeInteger(manifest.totalChunks) ||
        manifest.size <= 0 ||
        manifest.size > config.maxUploadBytes ||
        manifest.chunkSize <= 0 ||
        manifest.totalChunks <= 0 ||
        manifest.totalChunks > 5000 ||
        manifest.totalChunks !== Math.ceil(manifest.size / manifest.chunkSize)
      ) {
        return null;
      }
      return manifest;
    } catch {
      return null;
    }
  }

  function chunkExpectedSize(manifest, index) {
    return Math.min(
      manifest.chunkSize,
      manifest.size - index * manifest.chunkSize,
    );
  }

  async function persistUpload(file, fields, useOverrides) {
    const tempPath = file.path;
    let destination = null;
    try {
      const extension = extensionOf(file.originalname);
      const magic = await readFirstBytes(tempPath);
      if (!looksLikeAudio(magic, extension)) {
        throw uploadFailure(
          'That file does not look like audio. Choose an MP3, FLAC, WAV, OGG, Opus, M4A, AAC, AIFF or WMA file.',
        );
      }

      const [metadata, sha256] = await Promise.all([
        readAudioMetadata(tempPath),
        hashFile(tempPath),
      ]);

      const duplicate = db
        .prepare('SELECT id, title, artist FROM tracks WHERE sha256 = ?')
        .get(sha256);
      if (duplicate) {
        await fsp.rm(tempPath, { force: true });
        return {
          duplicate: true,
          trackId: duplicate.id,
          title: duplicate.title,
          artist: duplicate.artist,
          url: `/tracks/${duplicate.id}`,
        };
      }

      const originalName = safeDownloadName(file.originalname, extension);
      const baseName = path.basename(originalName, path.extname(originalName));
      const title =
        (useOverrides ? cleanText(fields.title, 200) : '') ||
        metadata.title ||
        cleanText(baseName, 200) ||
        'Untitled';
      const artist =
        (useOverrides ? cleanText(fields.artist, 200) : '') ||
        metadata.artist ||
        'Unknown artist';
      const album = (useOverrides ? cleanText(fields.album, 200) : '') || metadata.album || null;
      const genre = (useOverrides ? cleanText(fields.genre, 120) : '') || metadata.genre || null;
      const uploaderName = cleanText(fields.uploader_name, 60) || null;

      const fingerprintAnalysis = await analyzeFingerprint(tempPath, metadata.duration).catch(
        () => null,
      );
      const taggedBpm = normalizeBpm(metadata.bpm);
      const bpm = taggedBpm;
      const tooShortForAnalysis =
        Number.isFinite(metadata.duration) && metadata.duration > 0 && metadata.duration < 10;
      const bpmSource = taggedBpm != null ? 'tag' : tooShortForAnalysis ? 'none' : null;
      const waveform = fingerprintAnalysis
        ? JSON.stringify(fingerprintAnalysis.waveform)
        : null;
      const fingerprint = fingerprintAnalysis
        ? JSON.stringify(fingerprintAnalysis.fingerprint)
        : null;
      const fingerprintSource = fingerprintAnalysis ? 'analyzed' : 'none';

      const storedName = `${crypto.randomUUID()}.${extension}`;
      destination = path.join(config.uploadsDir, storedName);
      await fsp.rename(tempPath, destination);

      const result = db
        .prepare(
          `INSERT INTO tracks
             (uploader_name, title, artist, album, genre, release_year, duration_sec,
              bpm, bpm_source, waveform, fingerprint, fingerprint_source,
              original_name, stored_name, mime_type, size_bytes, sha256, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          uploaderName,
          title,
          artist,
          album,
          genre,
          metadata.year,
          metadata.duration,
          bpm,
          bpmSource,
          waveform,
          fingerprint,
          fingerprintSource,
          originalName,
          storedName,
          mimeForExtension(extension),
          file.size,
          sha256,
          new Date().toISOString(),
        );

      const trackId = Number(result.lastInsertRowid);

      if (metadata.picture) {
        const coverName = `${crypto.randomUUID()}.${metadata.picture.extension}`;
        try {
          await fsp.writeFile(path.join(config.coversDir, coverName), metadata.picture.data, {
            flag: 'wx',
          });
          db.prepare('UPDATE tracks SET cover_name = ? WHERE id = ?').run(coverName, trackId);
        } catch {
          // A cover is a bonus; never fail the upload because of it.
        }
      }

      if (fingerprintAnalysis) {
        try {
          updateSimilaritiesForTrack(db, trackId);
        } catch (error) {
          // Similarity is a bonus; never fail the upload because of it.
          console.warn(`[crate] similarity check failed for track ${trackId}:`, error);
        }
      }

      if (bpmSource == null) queueBpmDetection(db, config, trackId);

      return { duplicate: false, trackId, title, artist, url: `/tracks/${trackId}` };
    } catch (error) {
      if (destination) await fsp.rm(destination, { force: true }).catch(() => {});
      await fsp.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  function uploadFiles(req, res, next) {
    upload.array('audio', config.maxFilesPerUpload)(req, res, (error) => {
      if (!error) return next();

      const json = wantsJson(req);
      if (error.status === 403) {
        removeTempFiles(req.files).catch(() => {});
        if (json) {
          return res.status(403).json({
            ok: false,
            error: 'Your security token was missing or expired. Reload the page and try again.',
          });
        }
        return next(error);
      }

      let status = 400;
      let message = 'The upload could not be read. Try again with audio files.';
      if (error.code === 'LIMIT_FILE_SIZE') {
        const maxMb = Math.max(1, Math.round(config.maxUploadBytes / 1024 / 1024));
        status = 413;
        message = `That file is larger than the ${maxMb} MB limit.`;
      } else if (
        error.code === 'LIMIT_FILE_COUNT' ||
        error.code === 'LIMIT_UNEXPECTED_FILE'
      ) {
        message = `You can upload up to ${config.maxFilesPerUpload} files at once.`;
      } else if (error.code === 'UNSUPPORTED_AUDIO') {
        message =
          'Choose supported audio files: MP3, FLAC, WAV, OGG, Opus, M4A, AAC, AIFF or WMA.';
      }

      removeTempFiles(req.files).catch(() => {});
      if (status === 413) {
        console.warn(
          `[crate] upload rejected with 413 (${error.code || error.type || 'unknown'}), ` +
            `content-length=${req.get('content-length') || 'unknown'}, ` +
            `maxUploadBytes=${config.maxUploadBytes}`,
        );
      }
      if (json) return res.status(status).json({ ok: false, error: message });
      return renderUpload(res, { status, error: message, values: req.body ?? {} });
    });
  }

  router.get('/upload', (_req, res) => {
    renderUpload(res, { status: 200 });
  });

  router.post('/upload', uploadFiles, async (req, res, next) => {
    const files = Array.isArray(req.files) ? req.files : [];
    const json = wantsJson(req);

    try {
      if (!isValidCsrf(req)) {
        await removeTempFiles(files);
        const message = 'Your security token was missing or expired. Reload the page and try again.';
        if (json) return res.status(403).json({ ok: false, error: message });
        const error = new Error(message);
        error.status = 403;
        error.title = 'Request expired';
        error.hint = 'Go back, reload the page and try again.';
        return next(error);
      }

      if (files.length === 0) {
        const message = 'Choose at least one audio file to upload.';
        if (json) return res.status(400).json({ ok: false, error: message });
        return renderUpload(res, { status: 400, error: message, values: req.body ?? {} });
      }

      if (json && files.length > 1) {
        await removeTempFiles(files);
        return res.status(400).json({
          ok: false,
          error: 'Send one audio file per JSON request.',
        });
      }

      if (json) {
        const file = files[0];
        try {
          const result = await persistUpload(file, req.body ?? {}, true);
          return res.json({
            ok: true,
            file: file.originalname,
            duplicate: result.duplicate,
            track: {
              id: result.trackId,
              title: result.title,
              artist: result.artist,
              url: result.url,
            },
          });
        } catch (error) {
          if (!error.status) console.error('[crate] JSON upload failed:', error);
          return res.status(error.status || 500).json({
            ok: false,
            file: file.originalname,
            error: error.status ? error.message : 'That upload failed. Try again.',
          });
        }
      }

      const results = [];
      for (const file of files) {
        try {
          const result = await persistUpload(file, req.body ?? {}, files.length === 1);
          results.push({ file, ok: true, result });
        } catch (error) {
          if (!error.status) console.error('[crate] upload failed:', error);
          results.push({
            file,
            ok: false,
            error: error.status ? error.message : 'Upload failed.',
          });
        }
      }

      const successes = results.filter((entry) => entry.ok);
      const failures = results.filter((entry) => !entry.ok);

      if (failures.length > 0) {
        const details = failures
          .map((entry) => `${entry.file.originalname}: ${entry.error}`)
          .join(' ');
        const message = `Uploaded ${successes.length} of ${results.length} files. ${details}`;
        return renderUpload(res, { status: 400, error: message, values: req.body ?? {} });
      }

      if (successes.length === 1) {
        const result = successes[0].result;
        return res.redirect(
          `/tracks/${result.trackId}?notice=${result.duplicate ? 'already-here' : 'uploaded'}`,
        );
      }

      return res.redirect('/?notice=uploaded-many');
    } catch (error) {
      await removeTempFiles(files);
      return next(error);
    }
  });

  /* ---------------------------------------------------------------- */
  /* Chunked uploads                                                   */
  /* ---------------------------------------------------------------- */

  router.post('/upload/init', async (req, res) => {
    try {
      if (!isValidCsrf(req)) {
        return res.status(403).json({
          ok: false,
          error: 'Your security token was missing or expired. Reload the page and try again.',
        });
      }

      const body = req.body ?? {};
      const filename = safeDownloadName(String(body.filename ?? ''), 'audio');
      const extension = extensionOf(filename);
      if (!SUPPORTED_EXTENSIONS.includes(extension)) {
        return res.status(400).json({
          ok: false,
          error:
            'Choose a supported audio file: MP3, FLAC, WAV, OGG, Opus, M4A, AAC, AIFF or WMA.',
        });
      }

      const size = Number(body.size);
      if (!Number.isSafeInteger(size) || size <= 0) {
        return res.status(400).json({ ok: false, error: 'The file size is invalid.' });
      }
      if (size > config.maxUploadBytes) {
        return res.status(413).json({
          ok: false,
          error: `That file is larger than the ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB limit.`,
        });
      }

      const totalChunks = Math.ceil(size / config.chunkSizeBytes);
      if (totalChunks <= 0 || totalChunks > 5000) {
        return res.status(400).json({ ok: false, error: 'That file cannot be chunked.' });
      }

      const uploadId = crypto.randomUUID();
      const directory = path.join(config.chunksDir, uploadId);
      await fsp.mkdir(directory, { recursive: true });
      const manifest = {
        id: uploadId,
        filename,
        size,
        chunkSize: config.chunkSizeBytes,
        totalChunks,
        createdAt: new Date().toISOString(),
      };
      await fsp.writeFile(manifestPath(uploadId), JSON.stringify(manifest));

      return res.json({
        ok: true,
        uploadId,
        chunkSize: config.chunkSizeBytes,
        totalChunks,
      });
    } catch (error) {
      console.error('[crate] chunk init failed:', error);
      return res.status(500).json({ ok: false, error: 'Could not start the upload.' });
    }
  });

  router.post('/upload/chunk', chunkUploadSingle, async (req, res) => {
    const tempPath = req.file?.path;
    try {
      if (!isValidCsrf(req)) {
        await fsp.rm(tempPath, { force: true }).catch(() => {});
        return res.status(403).json({
          ok: false,
          error: 'Your security token was missing or expired. Reload the page and try again.',
        });
      }
      if (!req.file) {
        return res.status(400).json({ ok: false, error: 'No upload chunk was received.' });
      }

      const body = req.body ?? {};
      const uploadId = String(body.uploadId ?? '');
      const index = Number(body.index);
      if (!CHUNK_ID_RE.test(uploadId) || !Number.isSafeInteger(index) || index < 0) {
        await fsp.rm(tempPath, { force: true }).catch(() => {});
        return res.status(400).json({ ok: false, error: 'The upload chunk is invalid.' });
      }

      const manifest = await readChunkManifest(uploadId);
      if (!manifest) {
        await fsp.rm(tempPath, { force: true }).catch(() => {});
        return res.status(404).json({ ok: false, error: 'That upload has expired.' });
      }
      if (index >= manifest.totalChunks) {
        await fsp.rm(tempPath, { force: true }).catch(() => {});
        return res.status(400).json({ ok: false, error: 'The upload chunk index is invalid.' });
      }

      const expectedSize = chunkExpectedSize(manifest, index);
      if (req.file.size !== expectedSize) {
        await fsp.rm(tempPath, { force: true }).catch(() => {});
        return res.status(400).json({
          ok: false,
          error: 'The upload chunk size did not match the expected size.',
        });
      }

      const destination = path.join(config.chunksDir, uploadId, `${index}.part`);
      await fsp.mkdir(path.dirname(destination), { recursive: true });
      await fsp.rename(tempPath, destination);
      return res.json({ ok: true, index });
    } catch (error) {
      if (tempPath) await fsp.rm(tempPath, { force: true }).catch(() => {});
      console.error('[crate] chunk upload failed:', error);
      return res.status(500).json({ ok: false, error: 'The upload chunk could not be stored.' });
    }
  });

  router.post('/upload/complete', async (req, res) => {
    let finalPath = null;

    try {
      if (!isValidCsrf(req)) {
        return res.status(403).json({
          ok: false,
          error: 'Your security token was missing or expired. Reload the page and try again.',
        });
      }

      const body = req.body ?? {};
      const uploadId = String(body.uploadId ?? '');
      if (!CHUNK_ID_RE.test(uploadId)) {
        return res.status(400).json({ ok: false, error: 'The upload ID is invalid.' });
      }

      const completedPath = path.join(config.completedDir, `${uploadId}.json`);
      try {
        const cached = JSON.parse(await fsp.readFile(completedPath, 'utf8'));
        if (cached?.ok) return res.json(cached);
      } catch {
        // No completed marker yet.
      }

      const manifest = await readChunkManifest(uploadId);
      if (!manifest) {
        return res.status(404).json({ ok: false, error: 'That upload has expired.' });
      }

      if (completingUploads.has(uploadId)) {
        return res.status(425).json({
          ok: false,
          error: 'That upload is already being finalized. Retry shortly.',
        });
      }
      completingUploads.add(uploadId);

      try {
        const chunkPaths = [];
        for (let index = 0; index < manifest.totalChunks; index += 1) {
          const chunkPath = path.join(config.chunksDir, uploadId, `${index}.part`);
          let stat;
          try {
            stat = await fsp.stat(chunkPath);
          } catch {
            return res.status(409).json({
              ok: false,
              error: `Upload chunk ${index + 1} of ${manifest.totalChunks} is missing.`,
            });
          }
          if (stat.size !== chunkExpectedSize(manifest, index)) {
            return res.status(409).json({
              ok: false,
              error: `Upload chunk ${index + 1} of ${manifest.totalChunks} is incomplete.`,
            });
          }
          chunkPaths.push(chunkPath);
        }

        finalPath = path.join(config.tmpDir, `${uploadId}.assembled`);
        await fsp.rm(finalPath, { force: true });
        async function* readChunks() {
          for (const chunkPath of chunkPaths) {
            for await (const chunk of fs.createReadStream(chunkPath)) yield chunk;
          }
        }
        await pipeline(readChunks(), fs.createWriteStream(finalPath));

        const assembled = await fsp.stat(finalPath);
        if (assembled.size !== manifest.size) {
          throw new HttpError(400, 'The assembled upload size did not match.');
        }

        const result = await persistUpload(
          { path: finalPath, originalname: manifest.filename, size: manifest.size },
          body,
          true,
        );
        finalPath = null;

        const payload = {
          ok: true,
          duplicate: result.duplicate,
          track: {
            id: result.trackId,
            title: result.title,
            artist: result.artist,
            url: result.url,
          },
        };

        let markerWritten = false;
        try {
          await fsp.mkdir(config.completedDir, { recursive: true });
          await fsp.writeFile(completedPath, JSON.stringify(payload));
          markerWritten = true;
        } catch (error) {
          console.warn('[crate] could not write completed upload marker:', error);
        }
        if (markerWritten) {
          await fsp.rm(path.join(config.chunksDir, uploadId), { recursive: true, force: true });
        }
        return res.json(payload);
      } finally {
        completingUploads.delete(uploadId);
      }
    } catch (error) {
      if (finalPath) await fsp.rm(finalPath, { force: true }).catch(() => {});
      if (error.status) {
        return res.status(error.status).json({ ok: false, error: error.message });
      }
      console.error('[crate] upload completion failed:', error);
      return res.status(500).json({ ok: false, error: 'The upload could not be completed.' });
    }
  });

  /* ---------------------------------------------------------------- */
  /* Bulk download                                                    */
  /* ---------------------------------------------------------------- */

  function existingTrackFiles(rows) {
    return rows.filter((track) => {
      const filePath = path.join(config.uploadsDir, track.stored_name);
      return path.dirname(filePath) === config.uploadsDir && fs.existsSync(filePath);
    });
  }

  function streamZip(req, res, next, { entries, archiveName, trackIds }) {
    const headers = {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDisposition(archiveName),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };

    // HEAD must not read every selected file or count a download.
    if (req.method === 'HEAD') {
      return res.status(200).set(headers).end();
    }

    if (trackIds.length > 0) {
      const updatePlaceholders = trackIds.map(() => '?').join(', ');
      db.prepare(
        `UPDATE tracks SET download_count = download_count + 1 WHERE id IN (${updatePlaceholders})`,
      ).run(...trackIds);
    }

    const archive = new ZipArchive({ store: true });
    res.status(200).set(headers);

    let archiveFailed = false;
    const failArchive = (error) => {
      if (archiveFailed) return;
      archiveFailed = true;
      if (!res.headersSent) next(error);
      else if (!res.destroyed) res.destroy(error);
    };

    archive.on('warning', (error) => {
      if (error.code !== 'ENOENT') console.warn('[crate] zip warning:', error);
    });
    archive.on('error', failArchive);
    archive.pipe(res);

    for (const entry of entries) {
      let stats;
      try {
        // Passing stats skips archiver's asynchronous stat queue, which would
        // otherwise append entries in completion order instead of playlist
        // order. BPM order must survive into the ZIP.
        stats = fs.statSync(entry.path);
      } catch {
        continue;
      }
      archive.file(entry.path, { name: entry.name, stats });
    }
    return Promise.resolve(archive.finalize()).catch(failArchive);
  }

  function streamTracksZip(req, res, next, tracks, archiveName) {
    const usedNames = new Set();
    const entries = tracks.map((track) => ({
      path: path.join(config.uploadsDir, track.stored_name),
      name: uniqueArchiveName(track.original_name, usedNames),
    }));
    return streamZip(req, res, next, {
      entries,
      archiveName,
      trackIds: tracks.map((track) => track.id),
    });
  }

  router.get('/tracks/bulk-download', (req, res, next) => {
    const requestedIds = String(req.query.ids ?? '')
      .split(',')
      .filter((value) => /^\d{1,12}$/.test(value))
      .map((value) => Number(value));
    const ids = [...new Set(requestedIds)];

    if (ids.length === 0) {
      return next(
        new HttpError(400, 'Select at least one track to download.', {
          title: 'Nothing selected',
        }),
      );
    }

    if (ids.length > MAX_BULK_DOWNLOAD_TRACKS) {
      return next(
        new HttpError(
          400,
          `Select up to ${MAX_BULK_DOWNLOAD_TRACKS} files to download at once.`,
          { title: 'Too many files' },
        ),
      );
    }

    const placeholders = ids.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT id, original_name, stored_name
           FROM tracks WHERE id IN (${placeholders})`,
      )
      .all(...ids);
    const byId = new Map(rows.map((track) => [track.id, track]));
    const selected = existingTrackFiles(
      ids.map((id) => byId.get(id)).filter(Boolean),
    );

    if (selected.length === 0) {
      return next(notFound('None of those files are available.'));
    }

    return streamTracksZip(req, res, next, selected, 'crate-selection.zip');
  });

  router.get('/tracks/download-all', (req, res, next) => {
    const rows = db
      .prepare(
        `SELECT id, original_name, stored_name
           FROM tracks ORDER BY id ASC`,
      )
      .all();
    const selected = existingTrackFiles(rows);

    if (selected.length === 0) {
      return next(notFound('No files are available.'));
    }

    return streamTracksZip(req, res, next, selected, 'crate-library.zip');
  });

  /* ---------------------------------------------------------------- */
  /* Track pages                                                      */
  /* ---------------------------------------------------------------- */

  router.post('/tracks/:id/bpm', (req, res, next) => {
    requireCsrf(req);
    const id = parseId(req.params.id);
    if (!id) return next(notFound('That track does not exist.'));
    const track = db
      .prepare('SELECT id, bpm_source FROM tracks WHERE id = ?')
      .get(id);
    if (!track) return next(notFound('That track does not exist.'));

    const manualBpm = parseManualBpm(req.body?.bpm);
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('UPDATE tracks SET manual_bpm = ? WHERE id = ?').run(manualBpm, id);
      db.prepare(
        `UPDATE sets SET updated_at = ?
          WHERE id IN (SELECT set_id FROM set_tracks WHERE track_id = ?)`,
      ).run(now, id);
    })();

    if (manualBpm == null && track.bpm_source == null) {
      queueBpmDetection(db, config, id);
    }
    return res.redirect(`/tracks/${id}`);
  });

  router.get('/tracks/:id/bpm-status', (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next(notFound('That track does not exist.'));
    const track = db
      .prepare('SELECT manual_bpm, bpm_source FROM tracks WHERE id = ?')
      .get(id);
    if (!track) return next(notFound('That track does not exist.'));
    return res.json({
      ok: true,
      pending: track.manual_bpm == null && track.bpm_source == null ? 1 : 0,
    });
  });

  router.get('/tracks/:id', (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next(notFound('That track does not exist.'));
    const track = selectTrack.get(id);
    if (!track) return next(notFound('That track does not exist.'));
    const uploadedAtUnix = Math.floor(Date.parse(track.created_at) / 1000);
    return res.render('track', {
      title: track.title,
      track,
      backHref: listBackHref(req.query, config),
      uploaderName: track.uploader_name || 'Anonymous',
      uploadedAtUnix: Number.isFinite(uploadedAtUnix) ? uploadedAtUnix : null,
    });
  });

  router.get('/tracks/:id/download', (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next(notFound('That track does not exist.'));
    const track = selectTrack.get(id);
    if (!track) return next(notFound('That track does not exist.'));

    const filePath = path.join(config.uploadsDir, track.stored_name);
    if (path.dirname(filePath) !== config.uploadsDir) {
      return next(notFound('That file is not available.'));
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return next(notFound('That file is no longer on disk.'));
    }

    const mimeType = safeAudioMimeType(
      mimeForExtension(extensionOf(track.stored_name)),
      track.mime_type,
    );

    res.set({
      'Content-Type': mimeType,
      'Content-Length': String(stat.size),
      'Content-Disposition': contentDisposition(track.original_name),
      'Content-Description': 'File Transfer',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'none',
    });

    if (req.method === 'HEAD') return res.end();

    db.prepare('UPDATE tracks SET download_count = download_count + 1 WHERE id = ?').run(id);

    const stream = fs.createReadStream(filePath);
    stream.on('error', (error) => {
      if (!res.headersSent) return next(error);
      res.destroy(error);
    });
    res.on('close', () => stream.destroy());
    return stream.pipe(res);
  });

  router.get('/tracks/:id/stream', (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next(notFound('That track does not exist.'));
    const track = selectTrack.get(id);
    if (!track) return next(notFound('That track does not exist.'));

    const filePath = path.join(config.uploadsDir, track.stored_name);
    if (path.dirname(filePath) !== config.uploadsDir) {
      return next(notFound('That file is not available.'));
    }

    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return next(notFound('That file is no longer on disk.'));
    }

    const total = stat.size;
    const mimeType = safeAudioMimeType(
      mimeForExtension(extensionOf(track.stored_name)),
      track.mime_type,
    );
    const range = parseByteRange(req.headers.range, total);
    if (range === false) {
      return res
        .status(416)
        .set({
          'Content-Range': `bytes */${total}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        })
        .end();
    }

    const start = range ? range.start : 0;
    const end = range ? range.end : Math.max(0, total - 1);
    const status = range ? 206 : 200;
    const headers = {
      'Content-Type': mimeType,
      'Content-Length': String(total === 0 ? 0 : end - start + 1),
      'Content-Disposition': contentDisposition(
        track.original_name,
        mimeType === 'application/octet-stream' ? 'attachment' : 'inline',
      ),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
    res.status(status).set(headers);

    if (req.method === 'HEAD' || total === 0) return res.end();

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', (error) => {
      if (!res.headersSent) return next(error);
      res.destroy(error);
    });
    res.on('close', () => stream.destroy());
    return stream.pipe(res);
  });

  router.get('/tracks/:id/cover', (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next(notFound('No cover art.'));
    const track = db.prepare('SELECT cover_name FROM tracks WHERE id = ?').get(id);
    if (!track?.cover_name) return next(notFound('No cover art.'));

    // Only serve known image extensions. A legacy cover named .html or .svg
    // must never be rendered as an active document on this origin.
    const coverType = coverMimeType(track.cover_name);
    if (!coverType) return next(notFound('No cover art.'));

    return res.sendFile(
      track.cover_name,
      {
        root: config.coversDir,
        dotfiles: 'deny',
        headers: {
          'Content-Type': coverType,
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
        },
      },
      (error) => {
        if (!error || res.headersSent) return;
        if (error.status === 404) return next(notFound('No cover art.'));
        return next(error);
      },
    );
  });

  return router;
}
