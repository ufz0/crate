import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import MusicTempo from 'music-tempo';
import { readAudioMetadata } from './audio.js';

const SAMPLE_RATE = 22050;
const ANALYSIS_SECONDS = 90;
const MIN_SECONDS = 10;
const TIMEOUT_MS = 30_000;
const MAX_PCM_BYTES = SAMPLE_RATE * ANALYSIS_SECONDS * 4;

export const MIN_BPM = 70;
export const MAX_BPM = 180;

// Detectors often report half or double time. Fold any plausible BPM into the
// range DJs normally mix in; manual overrides are deliberately not normalized.
export function normalizeBpm(value) {
  let bpm = Number(value);
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) return null;
  while (bpm < MIN_BPM) bpm *= 2;
  while (bpm > MAX_BPM) bpm /= 2;
  return Math.round(bpm * 10) / 10;
}

function decodePcm(filePath) {
  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';

  return new Promise((resolve) => {
    let settled = false;
    let bytes = 0;
    const chunks = [];

    const process = spawn(
      ffmpegPath,
      [
        '-hide_banner',
        '-v',
        'error',
        '-nostdin',
        '-i',
        filePath,
        '-map',
        '0:a:0',
        '-vn',
        '-t',
        String(ANALYSIS_SECONDS),
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        '-f',
        'f32le',
        '-acodec',
        'pcm_f32le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.kill('SIGKILL');
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), TIMEOUT_MS);

    process.on('error', () => finish(null));
    process.stdout.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > MAX_PCM_BYTES) {
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    process.on('close', (code) => {
      if (settled) return;
      if (code !== 0 || bytes === 0) finish(null);
      else finish(Buffer.concat(chunks));
    });
  });
}

/**
 * Decode a bounded portion of the track and run beat tracking on it.
 * Embedded BPM tags are not used here; this is the audio itself.
 */
export async function analyzeBpm(filePath, durationHint = null) {
  if (Number.isFinite(durationHint) && durationHint > 0 && durationHint < MIN_SECONDS) {
    return null;
  }

  const pcm = await decodePcm(filePath);
  if (!pcm || pcm.length < SAMPLE_RATE * MIN_SECONDS * 4) return null;

  try {
    const samples = new Float32Array(
      pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
    );
    const result = new MusicTempo(samples);
    const bpm = normalizeBpm(result?.tempo);
    if (bpm == null) return null;
    return bpm;
  } catch {
    return null;
  }
}

const pendingByDb = new WeakMap();
const queueByDb = new WeakMap();

function pendingFor(db) {
  let pending = pendingByDb.get(db);
  if (!pending) {
    pending = new Set();
    pendingByDb.set(db, pending);
  }
  return pending;
}

function queueFor(db) {
  let queue = queueByDb.get(db);
  if (!queue) {
    queue = { running: false, ids: [] };
    queueByDb.set(db, queue);
  }
  return queue;
}

function drainBpmQueue(db, config) {
  const queue = queueFor(db);
  if (queue.running) return;
  const trackId = queue.ids.shift();
  if (trackId === undefined) return;

  queue.running = true;
  detectStoredTrackBpm(db, config, trackId)
    .catch((error) => {
      console.warn(`[crate] BPM detection failed for track ${trackId}:`, error);
    })
    .finally(() => {
      pendingFor(db).delete(trackId);
      queue.running = false;
      setImmediate(() => drainBpmQueue(db, config));
    });
}

/**
 * Read tags first, then analyze the audio only if no embedded BPM exists.
 * The conditional update keeps a concurrently queued detection from
 * overwriting a result that was already written.
 */
export async function detectStoredTrackBpm(db, config, trackId) {
  const track = db
    .prepare('SELECT id, stored_name, duration_sec, bpm_source FROM tracks WHERE id = ?')
    .get(trackId);
  if (!track || track.bpm_source !== null) return false;

  const filePath = path.join(config.uploadsDir, track.stored_name);
  if (path.dirname(filePath) !== config.uploadsDir || !fs.existsSync(filePath)) {
    return false;
  }

  let metadata = null;
  try {
    metadata = await readAudioMetadata(filePath);
  } catch {
    // Fall back to analysis with the stored duration.
  }

  const duration = metadata?.duration ?? track.duration_sec;
  let bpm = normalizeBpm(metadata?.bpm);
  let source = bpm != null ? 'tag' : 'none';

  if (bpm == null) {
    const analyzed = await analyzeBpm(filePath, duration);
    if (analyzed != null) {
      bpm = analyzed;
      source = 'analyzed';
    }
  }

  db.prepare(
    'UPDATE tracks SET bpm = ?, bpm_source = ? WHERE id = ? AND bpm_source IS NULL',
  ).run(bpm, source, track.id);
  return true;
}

/** Queue one track without delaying the request that triggered it. */
export function queueBpmDetection(db, config, trackId) {
  const pending = pendingFor(db);
  if (pending.has(trackId)) return;
  pending.add(trackId);
  queueFor(db).ids.push(trackId);
  drainBpmQueue(db, config);
}

/** Startup backfill for tracks imported before BPM columns existed. */
export async function backfillMissingBpm(db, config) {
  let tracks;
  try {
    tracks = db.prepare('SELECT id FROM tracks WHERE bpm_source IS NULL').all();
  } catch (error) {
    console.warn('[crate] could not list tracks for BPM backfill:', error);
    return;
  }

  const pending = pendingFor(db);
  for (const track of tracks) {
    if (pending.has(track.id)) continue;
    pending.add(track.id);
    try {
      await detectStoredTrackBpm(db, config, track.id);
    } catch (error) {
      console.warn(`[crate] BPM backfill failed for track ${track.id}:`, error);
    } finally {
      pending.delete(track.id);
    }
  }
}
