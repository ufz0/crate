import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { loadConfig, prepareStorage } from './config.js';
import { openDatabase } from './db.js';
import { analyzeBpm } from './bpm.js';
import { readAudioMetadata } from './audio.js';
import { backfillMissingFingerprints, recomputeSimilarities } from './similarity.js';
import { createTracksRouter } from './routes/tracks.js';
import { ensureCsrfCookie, parseCookies } from './security.js';
import { formatBytes, formatDate, formatDuration, formatNumber } from './format.js';

const NOTICES = {
  uploaded: { kind: 'success', text: 'The file is in the crate.' },
  'uploaded-many': { kind: 'success', text: 'The files are in the crate.' },
  'already-here': { kind: 'info', text: 'That exact file was already in the crate.' },
  merged: { kind: 'success', text: 'The tracks were merged.' },
  'merged-all': { kind: 'success', text: 'Exact duplicate tracks were merged.' },
  'no-exact-matches': { kind: 'info', text: 'There are no 100% matches to merge.' },
  ignored: { kind: 'success', text: 'That match is hidden from Similar.' },
};

const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TEMP_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

function removeStaleTempFiles(root) {
  const cutoff = Date.now() - TEMP_MAX_AGE_MS;

  function clean(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          clean(fullPath);
          if (fs.readdirSync(fullPath).length === 0 && fs.statSync(fullPath).mtimeMs < cutoff) {
            fs.rmdirSync(fullPath);
          }
        } else if (fs.statSync(fullPath).mtimeMs < cutoff) {
          fs.rmSync(fullPath, { force: true });
        }
      } catch {
        // ignore individual stale entries
      }
    }
  }

  clean(root);
}

async function backfillMissingBpm(db, config) {
  let tracks;
  try {
    tracks = db
      .prepare('SELECT id, stored_name FROM tracks WHERE bpm_source IS NULL')
      .all();
  } catch (error) {
    console.warn('[crate] could not list tracks for BPM backfill:', error);
    return;
  }

  for (const track of tracks) {
    try {
      const filePath = path.join(config.uploadsDir, track.stored_name);
      if (path.dirname(filePath) !== config.uploadsDir) continue;
      // Leave tracks whose file is gone untouched, so a restored file is still
      // analyzed on a later start instead of being locked to "none".
      if (!fs.existsSync(filePath)) continue;
      const metadata = await readAudioMetadata(filePath);
      const analyzedBpm = await analyzeBpm(filePath, metadata.duration);
      const bpm = analyzedBpm ?? metadata.bpm ?? null;
      const source = analyzedBpm != null ? 'analyzed' : metadata.bpm != null ? 'tag' : 'none';
      db.prepare(
        'UPDATE tracks SET bpm = ?, bpm_source = ? WHERE id = ? AND bpm_source IS NULL',
      ).run(bpm, source, track.id);
    } catch (error) {
      // Tag and BPM helpers resolve instead of throwing for unreadable files,
      // so a failure here is unexpected (usually the database) and worth a log.
      console.warn(`[crate] BPM backfill failed for track ${track.id}:`, error);
    }
  }
}

export function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  prepareStorage(config);
  removeStaleTempFiles(config.tmpDir);

  // Abandoned chunk uploads and completion markers otherwise accumulate for
  // the lifetime of the process (and can exhaust disk or inodes).
  const tempCleanupTimer = setInterval(
    () => removeStaleTempFiles(config.tmpDir),
    TEMP_CLEANUP_INTERVAL_MS,
  );
  tempCleanupTimer.unref();

  const db = openDatabase(config);

  // Existing tracks predate BPM extraction; read their tags in the background.
  backfillMissingBpm(db, config).catch((error) => {
    console.warn('[crate] BPM backfill stopped:', error);
  });

  // Fingerprints and their pair table arrived in v5. Analyze old tracks and
  // rebuild pairs without delaying the server start.
  setImmediate(() => {
    (async () => {
      const analyzed = await backfillMissingFingerprints(db, config);
      // Uploads keep their own pairs up to date. A full pass is only needed
      // when the backfill added fingerprints (for example after an upgrade).
      if (analyzed > 0) await recomputeSimilarities(db);
    })().catch((error) => {
      console.warn('[crate] similarity backfill stopped:', error);
    });
  });

  const countSimilarPairs = db.prepare(
    `SELECT COUNT(*) AS count
       FROM track_similarities s
      WHERE NOT EXISTS (
            SELECT 1 FROM ignored_similarities i
             WHERE i.track_a = s.track_a AND i.track_b = s.track_b
          )`,
  );

  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(config.projectRoot, 'views'));

  app.locals.secureCookies = config.secureCookies;
  app.locals.assetVersion = Date.now().toString(36);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; " +
        "form-action 'self'; img-src 'self' data:; media-src 'self'; " +
        "style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    });
    if (config.secureCookies) {
      res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    }
    next();
  });

  app.use(
    express.static(path.join(config.projectRoot, 'public'), {
      maxAge: config.env === 'production' ? '1h' : 0,
      etag: true,
      index: false,
    }),
  );

  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.use((req, res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    // Dynamic pages must not be cached, so a redeploy immediately points at
    // the new cache-busted asset URLs. Downloads/streams override this header.
    res.set('Cache-Control', 'no-store');
    res.locals.csrfToken = ensureCsrfCookie(req, res);
    res.locals.currentPath = req.path;
    res.locals.similarPairCount =
      req.path === '/similar' ? 0 : countSimilarPairs.get().count;
    res.locals.notice = Object.hasOwn(NOTICES, req.query.notice)
      ? NOTICES[req.query.notice]
      : null;
    res.locals.formatBytes = formatBytes;
    res.locals.formatDuration = formatDuration;
    res.locals.formatDate = formatDate;
    res.locals.formatNumber = formatNumber;
    next();
  });

  app.get('/healthz', (_req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      res.set('Cache-Control', 'no-store');
      return res.json({ status: 'ok' });
    } catch {
      return res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use(createTracksRouter({ db, config }));

  app.use((req, res) => {
    res.status(404).render('error', {
      title: 'Page not found',
      status: 404,
      message: 'There is nothing at that address.',
      hint: 'Return to the library to keep browsing.',
      bodyClass: '',
    });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return res.destroy();

    let status = Number(error.status) || Number(error.statusCode) || 500;
    if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;

    if (status >= 500) {
      console.error(`[crate] ${req.method} ${req.originalUrl}:`, error);
    }

    let message = status >= 500 ? 'Something went wrong on our side.' : error.message;
    let title = error.title ?? (status === 404 ? 'Page not found' : 'Something went wrong');
    let hint = error.hint ?? null;

    if (error.type === 'entity.too.large') {
      status = 413;
      title = 'Too much data';
      message = 'That form was larger than expected.';
      hint = 'Go back and try again.';
    }

    if (status === 500 && config.env === 'production') {
      message = 'Something went wrong while handling that request. Try again in a moment.';
    }

    return res.status(status).render('error', {
      title,
      status,
      message,
      hint,
      bodyClass: '',
    });
  });

  return {
    app,
    db,
    config,
    close() {
      clearInterval(tempCleanupTimer);
      if (db.open) db.close();
    },
  };
}
