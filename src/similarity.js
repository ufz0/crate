import fs from 'node:fs';
import path from 'node:path';
import { readAudioMetadata } from './audio.js';
import { analyzeFingerprint, fingerprintSimilarity } from './fingerprint.js';

// Same-recording transcodes score well above this; unrelated material stays
// well below it. See test/app.test.js for the encoding fixtures.
export const SIMILARITY_THRESHOLD = 0.85;

function pairKey(idA, idB) {
  return idA < idB ? [idA, idB] : [idB, idA];
}

const UPSERT_PAIR = `
  INSERT INTO track_similarities (track_a, track_b, score)
  VALUES (?, ?, ?)
  ON CONFLICT(track_a, track_b) DO UPDATE SET score = excluded.score
`;

/** Hide a pair from Similar without touching either track or file. */
export function ignoreSimilarityPair(db, idA, idB) {
  const [trackA, trackB] = idA < idB ? [idA, idB] : [idB, idA];
  db.prepare(
    `INSERT INTO ignored_similarities (track_a, track_b, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(track_a, track_b) DO NOTHING`,
  ).run(trackA, trackB, new Date().toISOString());
}

/**
 * Compare one track with every other fingerprinted track and upsert pairs
 * above the threshold. Used by the upload pipeline.
 */
export function updateSimilaritiesForTrack(db, trackId) {
  const track = db
    .prepare('SELECT id, fingerprint FROM tracks WHERE id = ?')
    .get(trackId);
  if (!track?.fingerprint) return 0;

  const others = db
    .prepare('SELECT id, fingerprint FROM tracks WHERE fingerprint IS NOT NULL AND id != ?')
    .all(trackId);
  if (others.length === 0) return 0;

  const upsert = db.prepare(UPSERT_PAIR);
  let pairs = 0;

  db.transaction(() => {
    for (const other of others) {
      const score = fingerprintSimilarity(track.fingerprint, other.fingerprint);
      if (score < SIMILARITY_THRESHOLD) continue;
      const [trackA, trackB] = pairKey(track.id, other.id);
      upsert.run(trackA, trackB, score);
      pairs += 1;
    }
  })();

  return pairs;
}

/**
 * Recompute the full pair set. New tracks uploaded while this runs keep the
 * pairs written by updateSimilaritiesForTrack: only pairs inside the snapshot
 * ID range are replaced.
 */
export async function recomputeSimilarities(db) {
  const tracks = db
    .prepare('SELECT id, fingerprint FROM tracks WHERE fingerprint IS NOT NULL ORDER BY id ASC')
    .all();
  if (tracks.length === 0) return;

  const maxSnapshotId = tracks[tracks.length - 1].id;
  const pairs = [];

  for (let index = 0; index < tracks.length; index += 1) {
    for (let other = index + 1; other < tracks.length; other += 1) {
      const score = fingerprintSimilarity(
        tracks[index].fingerprint,
        tracks[other].fingerprint,
      );
      if (score >= SIMILARITY_THRESHOLD) {
        pairs.push({ trackA: tracks[index].id, trackB: tracks[other].id, score });
      }
    }
    // Keep the server responsive while a large library is rescanned.
    if (index % 8 === 7) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  const upsert = db.prepare(UPSERT_PAIR);
  db.transaction(() => {
    db.prepare(
      'DELETE FROM track_similarities WHERE track_a <= ? AND track_b <= ?',
    ).run(maxSnapshotId, maxSnapshotId);
    for (const pair of pairs) {
      upsert.run(pair.trackA, pair.trackB, pair.score);
    }
  })();
}

/**
 * Tracks that predate audio fingerprints are analyzed in the background. Files
 * that are gone are left NULL so a restored file can be analyzed on a later
 * start, matching the BPM backfill behaviour.
 */
export async function backfillMissingFingerprints(db, config) {
  let tracks;
  try {
    tracks = db
      .prepare(
        'SELECT id, stored_name, duration_sec FROM tracks WHERE fingerprint_source IS NULL',
      )
      .all();
  } catch (error) {
    console.warn('[crate] could not list tracks for fingerprint backfill:', error);
    return 0;
  }

  let analyzed = 0;

  for (const track of tracks) {
    try {
      const filePath = path.join(config.uploadsDir, track.stored_name);
      if (path.dirname(filePath) !== config.uploadsDir) continue;
      if (!fs.existsSync(filePath)) continue;

      let durationHint = track.duration_sec;
      try {
        const metadata = await readAudioMetadata(filePath);
        if (Number.isFinite(metadata.duration)) durationHint = metadata.duration;
      } catch {
        // Fall back to the stored duration.
      }

      const analysis = await analyzeFingerprint(filePath, durationHint);
      db.prepare(
        `UPDATE tracks
            SET waveform = ?, fingerprint = ?, fingerprint_source = ?
          WHERE id = ? AND fingerprint_source IS NULL`,
      ).run(
        analysis ? JSON.stringify(analysis.waveform) : null,
        analysis ? JSON.stringify(analysis.fingerprint) : null,
        analysis ? 'analyzed' : 'none',
        track.id,
      );
      if (analysis) analyzed += 1;
    } catch (error) {
      console.warn(`[crate] fingerprint backfill failed for track ${track.id}:`, error);
    }
  }

  return analyzed;
}
