import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import {
  contentDisposition,
  extensionOf,
  hashFile,
  looksLikeAudio,
  mimeForExtension,
  readAudioMetadata,
  safeDownloadName,
  SUPPORTED_EXTENSIONS,
} from '../audio.js';
import { notFound } from '../errors.js';
import { cleanText, csrfCheck, isValidCsrf } from '../security.js';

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

function parseId(raw) {
  if (!/^\d{1,12}$/.test(String(raw ?? ''))) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parsePage(raw) {
  if (!/^\d{1,6}$/.test(String(raw ?? ''))) return 1;
  return Math.max(1, Number(raw));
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
    const pageSize = config.pageSize;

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
      totalPages,
      total,
      library,
    });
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
      files: 1,
      fields: 16,
      fieldSize: 20_000,
      parts: 24,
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

  function uploadSingle(req, res, next) {
    upload.single('audio')(req, res, (error) => {
      if (!error) return next();
      if (error.status === 403) return next(error);
      if (error.code === 'LIMIT_FILE_SIZE') {
        const maxMb = Math.max(1, Math.round(config.maxUploadBytes / 1024 / 1024));
        return renderUpload(res, {
          status: 413,
          error: `That file is larger than the ${maxMb} MB limit.`,
          values: req.body ?? {},
        });
      }
      if (error.code === 'UNSUPPORTED_AUDIO') {
        return renderUpload(res, {
          status: 400,
          error: 'Choose a supported audio file: MP3, FLAC, WAV, OGG, Opus, M4A, AAC, AIFF or WMA.',
          values: req.body ?? {},
        });
      }
      return renderUpload(res, {
        status: 400,
        error: 'The upload could not be read. Try again with a single audio file.',
        values: req.body ?? {},
      });
    });
  }

  router.get('/upload', (_req, res) => {
    renderUpload(res, { status: 200 });
  });

  router.post('/upload', uploadSingle, csrfCheck, async (req, res, next) => {
    const tempPath = req.file?.path;
    try {
      if (!req.file || !tempPath) {
        return renderUpload(res, {
          status: 400,
          error: 'Choose an audio file to upload.',
          values: req.body ?? {},
        });
      }

      const extension = extensionOf(req.file.originalname);
      const magic = await readFirstBytes(tempPath);
      if (!looksLikeAudio(magic, extension)) {
        await fsp.rm(tempPath, { force: true });
        return renderUpload(res, {
          status: 400,
          error: 'That file does not look like audio. Choose an MP3, FLAC, WAV, OGG, Opus, M4A, AAC, AIFF or WMA file.',
          values: req.body ?? {},
        });
      }

      const [metadata, sha256] = await Promise.all([
        readAudioMetadata(tempPath),
        hashFile(tempPath),
      ]);

      const duplicate = db.prepare('SELECT id FROM tracks WHERE sha256 = ?').get(sha256);
      if (duplicate) {
        await fsp.rm(tempPath, { force: true });
        return res.redirect(`/tracks/${duplicate.id}?notice=already-here`);
      }

      const originalName = safeDownloadName(req.file.originalname, extension);
      const baseName = path.basename(originalName, path.extname(originalName));
      const title =
        cleanText(req.body.title, 200) || metadata.title || cleanText(baseName, 200) || 'Untitled';
      const artist = cleanText(req.body.artist, 200) || metadata.artist || 'Unknown artist';
      const album = cleanText(req.body.album, 200) || metadata.album || null;
      const genre = cleanText(req.body.genre, 120) || metadata.genre || null;
      const uploaderName = cleanText(req.body.uploader_name, 60) || null;

      const storedName = `${crypto.randomUUID()}.${extension}`;
      const destination = path.join(config.uploadsDir, storedName);
      await fsp.rename(tempPath, destination);

      let trackId;
      try {
        const result = db
          .prepare(
            `INSERT INTO tracks
               (uploader_name, title, artist, album, genre, release_year, duration_sec,
                original_name, stored_name, mime_type, size_bytes, sha256, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            uploaderName,
            title,
            artist,
            album,
            genre,
            metadata.year,
            metadata.duration,
            originalName,
            storedName,
            mimeForExtension(extension),
            req.file.size,
            sha256,
            new Date().toISOString(),
          );
        trackId = Number(result.lastInsertRowid);
      } catch (error) {
        await fsp.rm(destination, { force: true });
        throw error;
      }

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

      return res.redirect(`/tracks/${trackId}?notice=uploaded`);
    } catch (error) {
      if (tempPath) fsp.rm(tempPath, { force: true }).catch(() => {});
      return next(error);
    }
  });

  /* ---------------------------------------------------------------- */
  /* Track pages                                                      */
  /* ---------------------------------------------------------------- */

  router.get('/tracks/:id', (req, res, next) => {
    const id = parseId(req.params.id);
    if (!id) return next(notFound('That track does not exist.'));
    const track = selectTrack.get(id);
    if (!track) return next(notFound('That track does not exist.'));
    return res.render('track', {
      title: track.title,
      track,
      uploaderName: track.uploader_name || 'Anonymous',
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

    db.prepare('UPDATE tracks SET download_count = download_count + 1 WHERE id = ?').run(id);

    res.set({
      'Content-Type': track.mime_type,
      'Content-Length': String(stat.size),
      'Content-Disposition': contentDisposition(track.original_name),
      'Content-Description': 'File Transfer',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'none',
    });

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
      'Content-Type': track.mime_type,
      'Content-Length': String(total === 0 ? 0 : end - start + 1),
      'Content-Disposition': contentDisposition(track.original_name, 'inline'),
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

    return res.sendFile(
      track.cover_name,
      {
        root: config.coversDir,
        dotfiles: 'deny',
        headers: {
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
