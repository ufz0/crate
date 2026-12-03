import fsp from 'node:fs/promises';
import path from 'node:path';
import { notFound } from './errors.js';

// A displayed 100% match. Fingerprints are rounded before storage, so a
// byte-for-byte different container of the same audio can still be exact.
export const EXACT_MATCH_THRESHOLD = 0.999;

const UPSERT_PAIR = `
  INSERT INTO track_similarities (track_a, track_b, score)
  VALUES (?, ?, ?)
  ON CONFLICT(track_a, track_b) DO UPDATE SET
    score = CASE WHEN excluded.score > score THEN excluded.score ELSE score END
`;

function orderedPair(a, b) {
  return a < b ? [a, b] : [b, a];
}

/**
 * Group all exact pairs into connected components. A group of three identical
 * tracks is one merge target, not three independent pair merges.
 */
export function exactMergePlan(db) {
  const rows = db
    .prepare(
      `SELECT s.track_a, s.track_b
         FROM track_similarities s
        WHERE s.score >= ?
          AND NOT EXISTS (
                SELECT 1 FROM ignored_similarities i
                 WHERE i.track_a = s.track_a AND i.track_b = s.track_b
              )
        ORDER BY s.track_a ASC, s.track_b ASC`,
    )
    .all(EXACT_MATCH_THRESHOLD);

  const parent = new Map();

  function add(id) {
    if (!parent.has(id)) parent.set(id, id);
  }

  function find(id) {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(id) !== id) {
      const next = parent.get(id);
      parent.set(id, root);
      id = next;
    }
    return root;
  }

  function union(a, b) {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootB, rootA);
  }

  for (const row of rows) {
    add(row.track_a);
    add(row.track_b);
    union(row.track_a, row.track_b);
  }

  const grouped = new Map();
  for (const id of parent.keys()) {
    const root = find(id);
    if (!grouped.has(root)) grouped.set(root, []);
    grouped.get(root).push(id);
  }

  const groups = [...grouped.values()]
    .map((ids) => ids.sort((a, b) => a - b))
    .filter((ids) => ids.length > 1);
  const removals = groups.reduce((count, ids) => count + ids.length - 1, 0);

  return { pairCount: rows.length, groups, removals };
}

async function removeDataFile(directory, name, label) {
  if (!name) return;
  const filePath = path.join(directory, name);
  if (path.dirname(filePath) !== directory) return;
  try {
    await fsp.rm(filePath, { force: true });
  } catch (error) {
    console.warn(`[crate] could not remove merged ${label} ${name}:`, error);
  }
}

function mergedValues(keep, remove) {
  return {
    title: keep.title === 'Untitled' ? remove.title : keep.title,
    artist: keep.artist === 'Unknown artist' ? remove.artist : keep.artist,
    album: keep.album || remove.album,
    genre: keep.genre || remove.genre,
    releaseYear: keep.release_year ?? remove.release_year,
    bpm: keep.bpm ?? remove.bpm,
    bpmSource: keep.bpm != null ? keep.bpm_source : remove.bpm_source,
    manualBpm: keep.manual_bpm ?? remove.manual_bpm,
    coverName: keep.cover_name || remove.cover_name,
    uploaderName: keep.uploader_name || remove.uploader_name,
    downloadCount: keep.download_count + remove.download_count,
    waveform: keep.waveform || remove.waveform,
    fingerprint: keep.fingerprint || remove.fingerprint,
    fingerprintSource:
      keep.fingerprint_source || remove.fingerprint_source,
  };
}

/**
 * Fold one track into the other. The lower id (the older entry) is kept.
 * Similarity pairs involving the removed track are transferred to the kept
 * track before the row is deleted, so the rest of the duplicate graph stays
 * intact. Audio and cover files are removed after the database commit.
 */
export async function mergeTrackPair(db, config, idA, idB) {
  const [keepId, removeId] = orderedPair(Number(idA), Number(idB));
  if (!Number.isSafeInteger(keepId) || !Number.isSafeInteger(removeId) || keepId === removeId) {
    throw notFound('Those tracks cannot be merged.');
  }

  const getTrack = db.prepare('SELECT * FROM tracks WHERE id = ?');
  const keep = getTrack.get(keepId);
  const remove = getTrack.get(removeId);
  if (!keep || !remove) {
    throw notFound('One of those tracks no longer exists.');
  }

  const values = mergedValues(keep, remove);
  const upsertPair = db.prepare(UPSERT_PAIR);

  db.transaction(() => {
    const related = db
      .prepare(
        `SELECT track_a, track_b, score
           FROM track_similarities
          WHERE track_a = ? OR track_b = ?`,
      )
      .all(removeId, removeId);

    for (const pair of related) {
      const other = pair.track_a === removeId ? pair.track_b : pair.track_a;
      if (other === keepId) continue;
      const [trackA, trackB] = orderedPair(keepId, other);
      upsertPair.run(trackA, trackB, pair.score);
    }

    const ignored = db
      .prepare(
        `SELECT track_a, track_b, created_at
           FROM ignored_similarities
          WHERE track_a = ? OR track_b = ?`,
      )
      .all(removeId, removeId);

    const insertIgnored = db.prepare(
      `INSERT INTO ignored_similarities (track_a, track_b, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(track_a, track_b) DO NOTHING`,
    );

    for (const pair of ignored) {
      const other = pair.track_a === removeId ? pair.track_b : pair.track_a;
      if (other === keepId) continue;
      const [trackA, trackB] = orderedPair(keepId, other);
      insertIgnored.run(trackA, trackB, pair.created_at);
    }

    // Keep set membership when a duplicate is merged away. If the kept track
    // is already in that set, the removed membership simply cascades.
    const setMemberships = db
      .prepare('SELECT set_id, position, added_at FROM set_tracks WHERE track_id = ?')
      .all(removeId);
    const alreadyInSet = db.prepare(
      'SELECT 1 AS found FROM set_tracks WHERE set_id = ? AND track_id = ?',
    );
    const moveMembership = db.prepare(
      'UPDATE set_tracks SET track_id = ? WHERE set_id = ? AND track_id = ?',
    );
    for (const membership of setMemberships) {
      if (alreadyInSet.get(membership.set_id, keepId)) continue;
      moveMembership.run(keepId, membership.set_id, removeId);
    }

    db.prepare(
      `UPDATE tracks
          SET title = ?, artist = ?, album = ?, genre = ?, release_year = ?,
              bpm = ?, bpm_source = ?, manual_bpm = ?, cover_name = ?,
              uploader_name = ?, download_count = ?, waveform = ?,
              fingerprint = ?, fingerprint_source = ?
        WHERE id = ?`,
    ).run(
      values.title,
      values.artist,
      values.album,
      values.genre,
      values.releaseYear,
      values.bpm,
      values.bpmSource,
      values.manualBpm,
      values.coverName,
      values.uploaderName,
      values.downloadCount,
      values.waveform,
      values.fingerprint,
      values.fingerprintSource,
      keepId,
    );

    db.prepare('DELETE FROM tracks WHERE id = ?').run(removeId);
  })();

  await removeDataFile(config.uploadsDir, remove.stored_name, 'audio');
  if (remove.cover_name && remove.cover_name !== values.coverName) {
    await removeDataFile(config.coversDir, remove.cover_name, 'cover');
  }

  return { keepId, removeId };
}

/** Merge every connected group of exact matches. Returns removed track count. */
export async function mergeExactMatches(db, config) {
  const plan = exactMergePlan(db);
  let removed = 0;

  for (const group of plan.groups) {
    const [keepId, ...removeIds] = group;
    for (const removeId of removeIds) {
      const exists = db.prepare('SELECT 1 AS found FROM tracks WHERE id = ?').get(removeId);
      if (!exists) continue;
      await mergeTrackPair(db, config, keepId, removeId);
      removed += 1;
    }
  }

  return removed;
}
