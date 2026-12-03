import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeBpm } from '../src/bpm.js';
import {
  bpmForFileName,
  sanitizeArchivePart,
  setFolderName,
  setTrackFileName,
  setZipName,
} from '../src/sets.js';

test('BPM detection normalizes half and double time into 70-180', () => {
  assert.equal(normalizeBpm(120), 120);
  assert.equal(normalizeBpm(60), 120);
  assert.equal(normalizeBpm(200), 100);
  assert.equal(normalizeBpm(65), 130);
  assert.equal(normalizeBpm(90.55), 90.6);
  assert.equal(normalizeBpm(null), null);
  assert.equal(normalizeBpm('nope'), null);
  assert.equal(normalizeBpm(10), null);
  assert.equal(normalizeBpm(500), null);
});

test('archive components are cross-platform safe', () => {
  assert.equal(sanitizeArchivePart('AC/DC'), 'AC DC');
  assert.equal(sanitizeArchivePart('A:B*C?D'), 'A B C D');
  assert.equal(sanitizeArchivePart('  ..hidden..  '), 'hidden');
  assert.equal(sanitizeArchivePart('../../evil'), 'evil');
  assert.equal(sanitizeArchivePart('CON'), '_CON');
  assert.equal(sanitizeArchivePart('con.mp3'), '_con.mp3');
  assert.equal(sanitizeArchivePart(''), 'Set');
  assert.equal(sanitizeArchivePart(null, 'Fallback'), 'Fallback');
});

test('set ZIP names keep a sanitized folder and BPM-ordered file names', () => {
  assert.equal(setFolderName('Road / Trip?'), 'Road Trip');
  assert.equal(setZipName('Road / Trip?'), 'Road Trip.zip');
  assert.equal(bpmForFileName(92), '092');
  assert.equal(bpmForFileName(120.4), '120');
  assert.equal(bpmForFileName(null), '---');

  assert.equal(
    setTrackFileName(1, 92, 'AC/DC', "Don't / Stop?", 'one?.wav'),
    "01-092BPM-ACDC-Don'tStop.wav",
  );
  assert.equal(
    setTrackFileName(12, null, 'Unknown?', 'Mystery', 'track.flac'),
    '12----BPM-Unknown-Mystery.flac',
  );
  assert.doesNotMatch(
    setTrackFileName(1, 92, 'AC/DC', "Don't / Stop?", 'one?.wav'),
    /\s/,
  );
});
