import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';

function makeWav({ frequency = 440, seconds = 3, sampleRate = 22050 } = {}) {
  const sampleCount = sampleRate * seconds;
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let index = 0; index < sampleCount; index += 1) {
    const sample = Math.sin((2 * Math.PI * frequency * index) / sampleRate) * 8000;
    buffer.writeInt16LE(Math.round(sample), 44 + index * 2);
  }

  return buffer;
}

const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitFor(predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await sleep(50);
  }
  return predicate();
}

test(
  'startup fingerprints existing tracks and rebuilds similarity pairs',
  { timeout: 30_000 },
  async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-backfill-'));
    const config = loadConfig({ dataDir });
    fs.mkdirSync(config.uploadsDir, { recursive: true });
    const wav = makeWav();
    fs.writeFileSync(path.join(config.uploadsDir, 'existing-one.wav'), wav);
    fs.writeFileSync(path.join(config.uploadsDir, 'existing-two.wav'), wav);

    const seeded = openDatabase(config);
    const insert = seeded.prepare(
      `INSERT INTO tracks
         (title, artist, duration_sec, original_name, stored_name, mime_type,
          size_bytes, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(
      'Existing One',
      'Backfill Test',
      3,
      'existing-one.wav',
      'existing-one.wav',
      'audio/wav',
      wav.length,
      'a'.repeat(64),
      '2026-01-01T00:00:00.000Z',
    );
    insert.run(
      'Existing Two',
      'Backfill Test',
      3,
      'existing-two.wav',
      'existing-two.wav',
      'audio/wav',
      wav.length,
      'b'.repeat(64),
      '2026-01-02T00:00:00.000Z',
    );
    seeded.close();

    const bundle = createApp({ dataDir, env: 'test' });
    try {
      const analyzed = await waitFor(() => {
        const rows = bundle.db
          .prepare('SELECT fingerprint, fingerprint_source, waveform FROM tracks ORDER BY id')
          .all();
        return rows.length === 2 &&
          rows.every((row) => row.fingerprint_source === 'analyzed')
          ? rows
          : null;
      });

      assert.ok(analyzed, 'the startup backfill should analyze both tracks');
      for (const track of analyzed) {
        assert.ok(track.fingerprint);
        assert.equal(JSON.parse(track.waveform).length, 96);
      }

      const pair = await waitFor(() =>
        bundle.db.prepare('SELECT score FROM track_similarities').get(),
      );
      assert.ok(pair, 'identical existing files should form a similarity pair');
      assert.ok(pair.score >= 0.85);
    } finally {
      bundle.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  },
);
