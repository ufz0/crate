import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import AdmZip from 'adm-zip';
import { createApp } from '../src/app.js';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function makeWav({ title, artist, album, year, frequency = 440, seconds = 1 } = {}) {
  const sampleRate = 44100;
  const sampleCount = sampleRate * seconds;
  const sampleBytes = sampleCount * 2;

  function chunk(id, data) {
    const pad = data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
    const header = Buffer.alloc(8);
    header.write(id, 0, 'latin1');
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, pad]);
  }

  function infoField(id, value) {
    const text = Buffer.from(`${value}\0`, 'latin1');
    const header = Buffer.alloc(8);
    header.write(id, 0, 'latin1');
    header.writeUInt32LE(text.length, 4);
    const pad = text.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
    return Buffer.concat([header, text, pad]);
  }

  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(1, 2);
  format.writeUInt32LE(sampleRate, 4);
  format.writeUInt32LE(sampleRate * 2, 8);
  format.writeUInt16LE(2, 12);
  format.writeUInt16LE(16, 14);

  const infoParts = [Buffer.from('INFO', 'latin1')];
  if (title) infoParts.push(infoField('INAM', title));
  if (artist) infoParts.push(infoField('IART', artist));
  if (album) infoParts.push(infoField('IPRD', album));
  if (year) infoParts.push(infoField('ICRD', String(year)));
  const info = Buffer.concat(infoParts);

  const samples = Buffer.alloc(sampleBytes);
  for (let i = 0; i < sampleCount; i += 1) {
    samples.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 7000),
      i * 2,
    );
  }

  const body = Buffer.concat([
    Buffer.from('WAVE', 'latin1'),
    chunk('fmt ', format),
    chunk('LIST', info),
    chunk('data', samples),
  ]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0);
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function makeBeatWav({ bpm = 120, seconds = 20, sampleRate = 44100 } = {}) {
  const samples = new Float32Array(sampleRate * seconds);
  const interval = (60 / bpm) * sampleRate;

  for (let beat = 0; beat * interval < samples.length; beat += 1) {
    const start = Math.round(beat * interval);
    for (let i = 0; i < 1200 && start + i < samples.length; i += 1) {
      const envelope = Math.exp(-i / 180);
      samples[start + i] +=
        Math.sin((2 * Math.PI * 60 * i) / sampleRate) * envelope * 0.9;
      if (i < 200) {
        samples[start + i] +=
          Math.sin((2 * Math.PI * 1800 * i) / sampleRate) * envelope * 0.4;
      }
    }
  }

  const dataSize = samples.length * 2;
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

  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767)));
    buffer.writeInt16LE(value, 44 + i * 2);
  }
  return buffer;
}

function makePatternWav({ seconds = 8, sampleRate = 22050 } = {}) {  const samples = new Float32Array(sampleRate * seconds);
  const notes = [261.63, 329.63, 392, 523.25, 440, 349.23];

  for (let i = 0; i < samples.length; i += 1) {
    const time = i / sampleRate;
    const step = Math.floor(time * 3);
    const note = notes[step % notes.length];
    const sinceStep = time - step / 3;
    const envelope = Math.exp(-sinceStep * 5.5);
    samples[i] =
      (Math.sin(2 * Math.PI * note * time) * 0.5 +
        Math.sin(2 * Math.PI * note * 2 * time) * 0.12 +
        Math.sin(2 * Math.PI * note * 3 * time) * 0.05) *
      envelope *
      (0.7 + 0.3 * Math.sin(2 * Math.PI * 0.5 * time));
  }

  const dataSize = samples.length * 2;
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

  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-32767, Math.min(32767, Math.round(samples[i] * 32767)));
    buffer.writeInt16LE(value, 44 + i * 2);
  }
  return buffer;
}

async function waitFor(check, { timeout = 15_000, interval = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function extractCsrf(html) {
  const match = html.match(/name="_csrf" value="([a-f0-9]{64})"/);
  assert.ok(match, 'expected a CSRF token in the page');
  return match[1];
}

function syncSafeInteger(value) {
  return Buffer.from([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function makeMp3({ title, artist, album, year, genre, bpm, coverPng }) {
  function frame(id, data) {
    const header = Buffer.alloc(10);
    header.write(id, 0, 'latin1');
    header.writeUInt32BE(data.length, 4);
    header.writeUInt16BE(0, 8);
    return Buffer.concat([header, data]);
  }
  function textFrame(id, value) {
    return frame(id, Buffer.concat([Buffer.from([0]), Buffer.from(value, 'latin1')]));
  }
  const frames = [
    textFrame('TIT2', title),
    textFrame('TPE1', artist),
    textFrame('TALB', album),
    textFrame('TYER', String(year)),
    textFrame('TCON', genre),
    ...(bpm ? [textFrame('TBPM', String(bpm))] : []),
    frame(
      'APIC',
      Buffer.concat([
        Buffer.from([0]),
        Buffer.from('image/png\0', 'latin1'),
        Buffer.from([3]),
        Buffer.from('\0', 'latin1'),
        coverPng,
      ]),
    ),
  ];
  const frameBytes = Buffer.concat(frames);
  const header = Buffer.concat([
    Buffer.from('ID3', 'latin1'),
    Buffer.from([3, 0, 0]),
    syncSafeInteger(frameBytes.length),
  ]);
  const mpegFrame = Buffer.alloc(417);
  mpegFrame[0] = 0xff;
  mpegFrame[1] = 0xfb;
  mpegFrame[2] = 0x90;
  mpegFrame[3] = 0x64;
  return Buffer.concat([header, frameBytes, mpegFrame]);
}

const coverPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const coverMp3 = makeMp3({
  title: 'Cover Test Song',
  artist: 'Cover Artist',
  album: 'Cover Album',
  year: 2025,
  genre: 'Ambient',
  bpm: 124,
  coverPng,
});

const taggedWav = makeWav({
  title: 'Tagged Evening',
  artist: 'The Testers',
  album: 'Fixture Album',
  year: 2024,
  frequency: 440,
});

class Client {
  constructor() {
    this.cookies = new Map();
    this.base = null;
  }

  async request(pathname, { method = 'GET', headers = {}, body } = {}) {
    const requestHeaders = { ...headers };
    const cookieHeader = [...this.cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    if (cookieHeader) requestHeaders.cookie = cookieHeader;

    const response = await fetch(`${this.base}${pathname}`, {
      method,
      headers: requestHeaders,
      body,
      redirect: 'manual',
    });

    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);

    for (const cookie of setCookies) {
      const pair = cookie.split(';')[0];
      const index = pair.indexOf('=');
      if (index === -1) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1);
      if (/max-age=0/i.test(cookie) && value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }

    return response;
  }

  async getPage(pathname) {
    const response = await this.request(pathname);
    const html = await response.text();
    return { response, html };
  }

  async csrfFrom(pathname) {
    const { html } = await this.getPage(pathname);
    return extractCsrf(html);
  }

  async postMultipart(pathname, fields, files, options = {}) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    const list = Array.isArray(files) ? files : files ? [files] : [];
    for (const file of list) {
      form.append(
        options.fieldName ?? 'audio',
        new Blob([file.buffer], { type: file.type ?? 'audio/wav' }),
        file.name,
      );
    }
    const headers = {};
    if (options.json) headers.accept = 'application/json';
    return this.request(pathname, { method: 'POST', body: form, headers });
  }

  async postFormJson(pathname, fields) {
    return this.request(pathname, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(fields).toString(),
    });
  }

  async postForm(pathname, fields) {
    return this.request(pathname, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });
  }
}

/* ------------------------------------------------------------------ */
/* Fixture                                                             */
/* ------------------------------------------------------------------ */

let server;
let bundle;
let base;
let tempDir;
let visitor;
const tracks = {};

function insertTrackFixture({
  title,
  artist,
  bpm = null,
  bpmSource = null,
  manualBpm = null,
  originalName = `${title}.wav`,
  buffer = makeWav({ title, artist }),
}) {
  const storedName = `set-fixture-${crypto.randomUUID()}.wav`;
  fs.writeFileSync(path.join(bundle.config.uploadsDir, storedName), buffer);
  const sha256 = crypto.randomUUID().replaceAll('-', '').padEnd(64, '0').slice(0, 64);
  const result = bundle.db
    .prepare(
      `INSERT INTO tracks
         (title, artist, bpm, bpm_source, manual_bpm, original_name, stored_name,
          mime_type, size_bytes, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      title,
      artist,
      bpm,
      bpmSource,
      manualBpm,
      originalName,
      storedName,
      'audio/wav',
      buffer.length,
      sha256,
      new Date().toISOString(),
    );
  return { id: Number(result.lastInsertRowid), storedName, buffer };
}

async function createSet(name, csrf) {
  const response = await visitor.postForm('/sets', { _csrf: csrf, name });
  assert.equal(response.status, 302, await response.text());
  return Number(response.headers.get('location').split('/').pop());
}

async function addTrackToSet(setId, trackId, csrf) {
  const response = await visitor.postForm(`/sets/${setId}/tracks`, {
    _csrf: csrf,
    track_id: String(trackId),
  });
  assert.equal(response.status, 302, await response.text());
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-test-'));
  bundle = createApp({
    dataDir: tempDir,
    maxUploadBytes: 2 * 1024 * 1024,
    chunkSizeBytes: 100 * 1024,
    pageSize: 2,
    secureCookies: false,
    env: 'test',
  });
  server = http.createServer(bundle.app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  visitor = new Client();
  visitor.base = base;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (bundle) bundle.close();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

test('library is public, account-free and download-focused', async () => {
  const response = await fetch(`${base}/`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /The shared crate/);
  assert.doesNotMatch(html, /No accounts?/i);
  assert.match(html, /No files yet/);
  assert.doesNotMatch(html, /Download all/);
  assert.doesNotMatch(html, /href="\/login"/);
  assert.doesNotMatch(html, /href="\/register"/);
  assert.doesNotMatch(html, /<audio[\s>]/i);
  assert.match(response.headers.get('content-security-policy'), /media-src 'self'/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cache-control'), 'no-store');

  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.length > 0);
  for (const cookie of cookies) {
    assert.match(cookie, /^crate_csrf=/);
    assert.doesNotMatch(cookie, /crate_session/);
  }

  const health = await fetch(`${base}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
});

test('upload page is public and account routes are gone', async () => {
  const upload = await visitor.getPage('/upload');
  assert.equal(upload.response.status, 200);
  assert.doesNotMatch(upload.html, /No account needed/i);
  assert.match(upload.html, /name="uploader_name"/);
  assert.match(upload.html, /name="audio"[^>]*multiple/);
  assert.match(upload.html, /Up to 150 files, 2 MB each/);
  assert.match(upload.html, /data-upload-form/);
  assert.match(upload.html, /data-upload-selection-list/);
  assert.match(upload.html, /data-chunk-size="102400"/);
  assert.match(upload.html, /data-upload-spinner/);
  assert.match(upload.html, /data-upload-submit-label/);
  assert.doesNotMatch(upload.html, /data-upload-queue/);
  assert.doesNotMatch(upload.html, /type="password"/);
  assert.doesNotMatch(upload.html, /href="\/login"/);

  for (const pathname of ['/login', '/register', '/account']) {
    const response = await fetch(`${base}${pathname}`);
    assert.equal(response.status, 404, `${pathname} should no longer exist`);
  }

  const logout = await fetch(`${base}/logout`, { method: 'POST', redirect: 'manual' });
  assert.equal(logout.status, 404);
});

test('upload rejects missing CSRF tokens, unsupported types, fake audio and oversized files', async () => {
  const csrf = await visitor.csrfFrom('/upload');

  const noCsrf = await visitor.postMultipart(
    '/upload',
    { title: 'No token' },
    { buffer: taggedWav, name: 'tagged.wav' },
  );
  assert.equal(noCsrf.status, 403);
  assert.match(await noCsrf.text(), /Request expired/);

  const wrongType = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, title: 'Text file' },
    { buffer: Buffer.from('just some text, not audio'), name: 'fake.txt', type: 'text/plain' },
  );
  assert.equal(wrongType.status, 400);
  assert.match(await wrongType.text(), /supported audio file/);

  const fakeAudio = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, title: 'Fake audio' },
    { buffer: Buffer.from('this is definitely not a RIFF file'), name: 'fake.wav' },
  );
  assert.equal(fakeAudio.status, 400);
  assert.match(await fakeAudio.text(), /does not look like audio/);

  const missingFile = await visitor.postMultipart('/upload', { _csrf: csrf });
  assert.equal(missingFile.status, 400);
  assert.match(await missingFile.text(), /Choose at least one audio file/);

  const tooLarge = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, title: 'Too large' },
    { buffer: Buffer.alloc(2 * 1024 * 1024 + 1024, 0), name: 'big.wav' },
  );
  assert.equal(tooLarge.status, 413);
  assert.match(await tooLarge.text(), /larger than the 2 MB limit/);
});

test('tagged audio is stored with a display name and downloadable as an attachment', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const upload = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, genre: 'Jazz', uploader_name: 'Alice' },
    { buffer: taggedWav, name: 'tagged.wav' },
  );

  assert.equal(upload.status, 302);
  const location = upload.headers.get('location');
  const match = location.match(/^\/tracks\/(\d+)\?notice=uploaded$/);
  assert.ok(match, `unexpected redirect ${location}`);
  tracks.taggedId = Number(match[1]);

  const trackPage = await visitor.getPage(`/tracks/${tracks.taggedId}`);
  assert.equal(trackPage.response.status, 200);
  const unixMatch = trackPage.html.match(/data-unix-timestamp="(\d+)"/);
  assert.ok(unixMatch, 'track page should expose a Unix upload timestamp');
  assert.ok(
    Math.abs(Date.now() / 1000 - Number(unixMatch[1])) < 300,
    'the Unix upload timestamp should be the real current time',
  );
  assert.match(trackPage.html, /\/app\.js\?v=[a-z0-9]+/);
  assert.match(trackPage.html, /Tagged Evening/);
  assert.match(trackPage.html, /The Testers/);
  assert.match(trackPage.html, /Fixture Album/);
  assert.match(trackPage.html, /2024/);
  assert.match(trackPage.html, /Jazz/);
  assert.match(trackPage.html, /<span class="bpm-value">\s*—\s*<\/span>/);
  assert.match(trackPage.html, /Shared by Alice/);
  assert.doesNotMatch(trackPage.html, /Uploaded by<\/dt/);
  assert.match(trackPage.html, /<dt>Added<\/dt><dd><time[^>]*data-unix-timestamp="\d+"/);
  assert.match(trackPage.html, /data-local-format="datetime"/);
  assert.match(trackPage.html, /<dt>Added<\/dt><dd>.*?\d{2}:\d{2}.*?<\/dd>/s);
  assert.doesNotMatch(trackPage.html, /\b(?:AM|PM)\b/);
  assert.match(trackPage.html, /audio\/wav/);
  assert.match(trackPage.html, /Download file/);
  assert.match(
    trackPage.html,
    new RegExp(
      `<a[^>]*href="/tracks/${tracks.taggedId}/download"[^>]*data-download(?=[\\s>])[^>]*>`,
    ),
  );
  assert.match(trackPage.html, /<span data-download-label>Download file<\/span>/);
  assert.match(trackPage.html, /<span data-download-icon>/);
  assert.match(trackPage.html, /<span data-download-check hidden>/);
  assert.match(trackPage.html, /body class="has-player"/);
  assert.match(trackPage.html, /data-player-toggle/);
  assert.match(trackPage.html, /data-player-seek/);
  assert.match(trackPage.html, /data-player-volume/);
  assert.match(trackPage.html, new RegExp(`/tracks/${tracks.taggedId}/stream`));
  assert.doesNotMatch(trackPage.html, /<audio\b[^>]*\bcontrols\b/is);
  assert.doesNotMatch(trackPage.html, /preview-player/);
  assert.doesNotMatch(trackPage.html, /<dialog/i);
  assert.doesNotMatch(trackPage.html, /Remove file/);

  const library = await fetch(`${base}/`);
  const libraryHtml = await library.text();
  assert.match(libraryHtml, /Tagged Evening/);
  assert.match(libraryHtml, /The Testers/);
  assert.match(
    libraryHtml,
    new RegExp(
      `<a[^>]*href="/tracks/${tracks.taggedId}/download"[^>]*data-download(?=[\\s>])[^>]*>`,
    ),
  );
  assert.match(
    libraryHtml,
    /<span class="download-label" data-download-label>Download<\/span>/,
  );
  assert.match(libraryHtml, /<span data-download-icon>/);
  assert.match(libraryHtml, /<span data-download-check hidden>/);

  const download = await fetch(`${base}/tracks/${tracks.taggedId}/download`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'audio/wav');
  assert.equal(download.headers.get('accept-ranges'), 'none');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.match(download.headers.get('content-disposition'), /tagged\.wav/);
  const downloadedBytes = Buffer.from(await download.arrayBuffer());
  assert.equal(downloadedBytes.length, taggedWav.length);
  assert.ok(downloadedBytes.equals(taggedWav), 'downloaded bytes should match the upload');

  const rangedDownload = await fetch(`${base}/tracks/${tracks.taggedId}/download`, {
    headers: { range: 'bytes=0-10' },
  });
  assert.equal(rangedDownload.status, 200, 'range requests are served as full downloads');
  const rangedBytes = Buffer.from(await rangedDownload.arrayBuffer());
  assert.equal(rangedBytes.length, taggedWav.length);

  const refreshed = await fetch(`${base}/tracks/${tracks.taggedId}`);
  assert.match(await refreshed.text(), /<dd>2<\/dd>/);
});

test('preview streams support byte ranges and do not count as downloads', async () => {
  const size = taggedWav.length;

  const full = await fetch(`${base}/tracks/${tracks.taggedId}/stream`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'audio/wav');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.match(full.headers.get('content-disposition'), /^inline;/);
  assert.doesNotMatch(full.headers.get('content-disposition'), /^attachment/);
  const fullBytes = Buffer.from(await full.arrayBuffer());
  assert.equal(fullBytes.length, size);
  assert.ok(fullBytes.equals(taggedWav), 'full preview stream should match the upload');

  const partial = await fetch(`${base}/tracks/${tracks.taggedId}/stream`, {
    headers: { range: 'bytes=10-109' },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 10-109/${size}`);
  assert.equal(partial.headers.get('content-length'), '100');
  const partialBytes = Buffer.from(await partial.arrayBuffer());
  assert.equal(partialBytes.length, 100);
  assert.ok(partialBytes.equals(taggedWav.subarray(10, 110)));

  const suffix = await fetch(`${base}/tracks/${tracks.taggedId}/stream`, {
    headers: { range: 'bytes=-16' },
  });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), `bytes ${size - 16}-${size - 1}/${size}`);
  const suffixBytes = Buffer.from(await suffix.arrayBuffer());
  assert.ok(suffixBytes.equals(taggedWav.subarray(size - 16)));

  const openEnded = await fetch(`${base}/tracks/${tracks.taggedId}/stream`, {
    headers: { range: 'bytes=0-' },
  });
  assert.equal(openEnded.status, 206);
  assert.equal(openEnded.headers.get('content-range'), `bytes 0-${size - 1}/${size}`);
  await openEnded.arrayBuffer();

  const invalid = await fetch(`${base}/tracks/${tracks.taggedId}/stream`, {
    headers: { range: 'bytes=999999-' },
  });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), `bytes */${size}`);
  assert.equal((await invalid.arrayBuffer()).byteLength, 0);

  const page = await fetch(`${base}/tracks/${tracks.taggedId}`);
  assert.match(await page.text(), /<dd>2<\/dd>/);
});

test('embedded cover art is extracted and served', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const upload = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, uploader_name: 'Bob' },
    { buffer: coverMp3, name: 'cover-fixture.mp3', type: 'audio/mpeg' },
  );
  assert.equal(upload.status, 302);
  const id = Number(upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]);
  tracks.coverId = id;

  const page = await visitor.getPage(`/tracks/${id}`);
  assert.match(page.html, /Cover Test Song/);
  assert.match(page.html, /Cover Artist/);
  assert.match(page.html, /Cover Album/);
  assert.match(page.html, /Ambient/);
  assert.match(page.html, /2025/);
  assert.match(page.html, /audio\/mpeg/);
  assert.match(page.html, /<span class="bpm-value">\s*124\s*<\/span>/);
  assert.match(page.html, /<img class="cover cover--lg"/);
  assert.match(page.html, /Shared by Bob/);

  const cover = await fetch(`${base}/tracks/${id}/cover`);
  assert.equal(cover.status, 200);
  assert.equal(cover.headers.get('content-type'), 'image/png');
  assert.match(cover.headers.get('cache-control'), /immutable/);
  const coverBytes = Buffer.from(await cover.arrayBuffer());
  assert.ok(coverBytes.equals(coverPng), 'cover endpoint should return the embedded image');

  const download = await fetch(`${base}/tracks/${id}/download`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'audio/mpeg');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  const downloaded = Buffer.from(await download.arrayBuffer());
  assert.ok(downloaded.equals(coverMp3));

  const missingCover = await fetch(`${base}/tracks/${tracks.taggedId}/cover`);
  assert.equal(missingCover.status, 404);
});

test('any visitor can upload anonymously and see an Anonymous credit', async () => {
  const secondVisitor = new Client();
  secondVisitor.base = base;
  const anonymousWav = makeWav({
    title: 'No Name Needed',
    artist: 'Another Visitor',
    frequency: 550,
  });
  const csrf = await secondVisitor.csrfFrom('/upload');
  const upload = await secondVisitor.postMultipart(
    '/upload',
    { _csrf: csrf },
    { buffer: anonymousWav, name: 'anonymous.wav' },
  );
  assert.equal(upload.status, 302);
  const id = Number(upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]);
  tracks.anonymousId = id;

  const page = await fetch(`${base}/tracks/${id}`);
  const html = await page.text();
  assert.match(html, /No Name Needed/);
  assert.match(html, /Shared by Anonymous/);
  assert.doesNotMatch(html, /Uploaded by<\/dt/);
  assert.doesNotMatch(html, /crate_session/);
});

test('unsafe titles are escaped and download filenames stay flat', async () => {
  const thirdVisitor = new Client();
  thirdVisitor.base = base;
  const unsafeWav = makeWav({ title: 'Unsafe', artist: 'Visitor', frequency: 660 });
  const csrf = await thirdVisitor.csrfFrom('/upload');
  const upload = await thirdVisitor.postMultipart(
    '/upload',
    {
      _csrf: csrf,
      title: '<script>alert("x")</script>',
      uploader_name: '<b>Unsafe</b>',
    },
    { buffer: unsafeWav, name: '../../evil.wav' },
  );
  assert.equal(upload.status, 302);
  const id = Number(upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]);
  tracks.unsafeId = id;

  const page = await thirdVisitor.getPage(`/tracks/${id}`);
  assert.match(page.html, /&lt;script&gt;alert\(&#34;x&#34;\)&lt;\/script&gt;/);
  assert.match(page.html, /&lt;b&gt;Unsafe&lt;\/b&gt;/);
  assert.doesNotMatch(page.html, /<script>alert\("x"\)<\/script>/);
  assert.doesNotMatch(page.html, /<b>Unsafe<\/b>/);

  const download = await fetch(`${base}/tracks/${id}/download`);
  const disposition = download.headers.get('content-disposition');
  assert.doesNotMatch(disposition, /\.\.\//);
  await download.arrayBuffer();
});

test('search and sorting work across titles, artists, albums and names', async () => {
  const byArtist = await fetch(`${base}/?q=The+Testers`);
  const artistHtml = await byArtist.text();
  assert.match(artistHtml, /Tagged Evening/);
  assert.match(artistHtml, /1 file matches/);

  const byAlbum = await fetch(`${base}/?q=Fixture+Album`);
  assert.match(await byAlbum.text(), /Tagged Evening/);

  const byUploader = await fetch(`${base}/?q=Alice`);
  assert.match(await byUploader.text(), /Tagged Evening/);

  const noResults = await fetch(`${base}/?q=nothing-matches-this`);
  const emptyHtml = await noResults.text();
  assert.match(emptyHtml, /No files match that search/);
  assert.doesNotMatch(emptyHtml, /Tagged Evening/);

  for (const sort of ['oldest', 'title', 'artist', 'downloads']) {
    const response = await fetch(`${base}/?sort=${sort}`);
    assert.equal(response.status, 200);
  }
});

test('duplicate uploads point back to the existing file', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const duplicate = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, title: 'A different title' },
    { buffer: taggedWav, name: 'same-bytes.wav' },
  );

  assert.equal(duplicate.status, 302);
  assert.equal(duplicate.headers.get('location'), `/tracks/${tracks.taggedId}?notice=already-here`);

  const page = await visitor.getPage(`/tracks/${tracks.taggedId}?notice=already-here`);
  assert.match(page.html, /already in the crate/);

  const taggedCount = bundle.db
    .prepare("SELECT COUNT(*) AS count FROM tracks WHERE title = 'Tagged Evening'")
    .get().count;
  assert.equal(taggedCount, 1);
  const differentTitle = bundle.db
    .prepare("SELECT COUNT(*) AS count FROM tracks WHERE title = 'A different title'")
    .get().count;
  assert.equal(differentTitle, 0);
});

test('library pagination works with the configured page size', async () => {
  const firstPage = await visitor.getPage('/');
  assert.match(firstPage.html, /Page 1 of 2/);
  assert.match(firstPage.html, /Next/);

  const secondPage = await visitor.getPage('/?page=2');
  assert.match(secondPage.html, /Page 2 of 2/);
  assert.match(secondPage.html, /Previous/);
  assert.match(secondPage.html, /data-bulk-limit="200"/);
  assert.doesNotMatch(secondPage.html, /Next<\/a>/);
});

test('the library offers a page size selector', async () => {
  const firstPage = await visitor.getPage('/');
  assert.match(firstPage.html, /id="per_page"/);
  assert.match(firstPage.html, /<option value="2" selected>2 per page<\/option>/);
  for (const size of [10, 20, 50, 100, 150, 300, 500]) {
    assert.match(firstPage.html, new RegExp(`<option value="${size}">${size} per page</option>`));
  }

  const largerPage = await visitor.getPage('/?per_page=20');
  assert.match(largerPage.html, /<option value="20" selected>20 per page<\/option>/);
  assert.doesNotMatch(largerPage.html, /class="pagination"/);

  const invalidPage = await visitor.getPage('/?per_page=999');
  assert.match(invalidPage.html, /<option value="2" selected>2 per page<\/option>/);
  assert.match(invalidPage.html, /Page 1 of 2/);

  const nextPage = await visitor.getPage('/?per_page=2&page=2');
  assert.match(nextPage.html, /href="\/\?per_page=2&amp;page=1"/);
  assert.match(nextPage.html, /Page 2 of 2/);
});

test('track links carry the current library query back to the same page', async () => {
  const listState = 'q=The+Testers&sort=title&per_page=20&page=2';
  const escapedState = 'q=The+Testers&amp;sort=title&amp;per_page=20&amp;page=2';
  const library = await visitor.getPage(`/?${listState}`);
  assert.equal(library.response.status, 200);

  const detailHref = `/tracks/${tracks.taggedId}?${escapedState}`;
  assert.ok(
    library.html.includes(`class="track-cover-link" href="${detailHref}"`),
    'the cover link should carry the library query',
  );
  assert.ok(
    library.html.includes(`class="track-title" href="${detailHref}"`),
    'the title link should carry the library query',
  );

  const detail = await visitor.getPage(`/tracks/${tracks.taggedId}?${listState}`);
  assert.equal(detail.response.status, 200);
  assert.ok(
    detail.html.includes(`<a class="back-link" href="/?${escapedState}">`),
    'the back link should return to the same library URL',
  );

  const secondPage = await visitor.getPage('/?per_page=2&page=2');
  assert.ok(
    secondPage.html.includes('href="/?per_page=2&amp;page=1"'),
    'pagination links should keep their existing query format',
  );
  const secondPageDetail = secondPage.html.match(/class="track-title" href="([^"]+)"/);
  assert.ok(secondPageDetail, 'the second page should have a track link');
  const secondPageTrack = await visitor.getPage(secondPageDetail[1].replaceAll('&amp;', '&'));
  assert.ok(
    secondPageTrack.html.includes('<a class="back-link" href="/?per_page=2&amp;page=2">'),
    'a default page-size link should still return to page two',
  );
});

test('track pages ignore invalid library parameters', async () => {
  const invalid = await visitor.getPage(
    `/tracks/${tracks.taggedId}?sort=evil&per_page=999&page=-1`,
  );
  assert.equal(invalid.response.status, 200);
  assert.ok(
    invalid.html.includes('<a class="back-link" href="/">'),
    'invalid list parameters should fall back to the library root',
  );
  assert.doesNotMatch(
    invalid.html,
    /class="back-link"[^>]*(?:sort=evil|per_page=999|page=-1)/,
  );

  const mixed = await visitor.getPage(
    `/tracks/${tracks.taggedId}?q=The+Testers&sort=evil&per_page=999&page=-1`,
  );
  assert.ok(
    mixed.html.includes('<a class="back-link" href="/?q=The+Testers">'),
    'only valid list parameters should be kept',
  );
});

test('JSON uploads return a per-file result for the progress UI', async () => {
  const jsonWav = makeWav({
    title: 'JSON Upload',
    artist: 'JSON Artist',
    frequency: 720,
  });
  const csrf = await visitor.csrfFrom('/upload');

  const upload = await visitor.postMultipart(
    '/upload',
    {
      _csrf: csrf,
      uploader_name: 'JSON Tester',
      title: 'JSON Override',
    },
    { buffer: jsonWav, name: 'json-upload.wav' },
    { json: true },
  );

  assert.equal(upload.status, 200);
  assert.equal(upload.headers.get('content-type'), 'application/json; charset=utf-8');
  const payload = await upload.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.duplicate, false);
  assert.match(payload.track.url, /^\/tracks\/\d+$/);
  assert.equal(payload.track.title, 'JSON Override');
  const page = await fetch(`${base}${payload.track.url}`);
  assert.match(await page.text(), /JSON Override/);

  const duplicate = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, uploader_name: 'JSON Tester' },
    { buffer: jsonWav, name: 'same-json-upload.wav' },
    { json: true },
  );
  const duplicatePayload = await duplicate.json();
  assert.equal(duplicate.status, 200);
  assert.equal(duplicatePayload.ok, true);
  assert.equal(duplicatePayload.duplicate, true);
  assert.equal(duplicatePayload.track.url, payload.track.url);
});

test('multiple files can be uploaded in one form submission', async () => {
  const multiOne = makeWav({ title: 'Batch One', artist: 'Batch Artist', frequency: 740 });
  const multiTwo = makeWav({ title: 'Batch Two', artist: 'Batch Artist', frequency: 760 });
  const csrf = await visitor.csrfFrom('/upload');

  const upload = await visitor.postMultipart(
    '/upload',
    {
      _csrf: csrf,
      uploader_name: 'Batch Tester',
      title: 'This override must be ignored for multi-upload',
    },
    [
      { buffer: multiOne, name: 'batch-one.wav' },
      { buffer: multiTwo, name: 'batch-two.wav' },
    ],
  );

  assert.equal(upload.status, 302);
  assert.equal(upload.headers.get('location'), '/?notice=uploaded-many');

  const batchTracks = bundle.db
    .prepare(
      "SELECT title FROM tracks WHERE uploader_name = 'Batch Tester' ORDER BY id ASC",
    )
    .all()
    .map((row) => row.title);
  assert.deepEqual(batchTracks, ['Batch One', 'Batch Two']);

  const notice = await fetch(`${base}/?notice=uploaded-many`);
  assert.match(await notice.text(), /The files are in the crate/);
});

test('similar recordings are paired across encodings and unrelated tones stay apart', async () => {
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crate-similar-'));
  try {
    const sourceWav = makePatternWav({ seconds: 8 });
    const sourcePath = path.join(fixtureDir, 'pattern.wav');
    const mp3Path = path.join(fixtureDir, 'pattern.mp3');
    fs.writeFileSync(sourcePath, sourceWav);

    const transcode = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-i',
        sourcePath,
        '-filter:a',
        'volume=0.35',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '128k',
        mp3Path,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(transcode.status, 0, transcode.stderr);
    const mp3Bytes = fs.readFileSync(mp3Path);
    assert.notDeepEqual(mp3Bytes, sourceWav);

    const csrf = await visitor.csrfFrom('/upload');
    const wavUpload = await visitor.postMultipart(
      '/upload',
      {
        _csrf: csrf,
        title: 'Pattern Original',
        artist: 'Similarity Test',
        uploader_name: 'Similarity Test',
      },
      { buffer: sourceWav, name: 'pattern.wav' },
    );
    assert.equal(wavUpload.status, 302);
    const wavId = Number(wavUpload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]);

    const mp3Upload = await visitor.postMultipart(
      '/upload',
      {
        _csrf: csrf,
        title: 'Pattern Transcode',
        artist: 'Similarity Test',
        uploader_name: 'Similarity Test',
      },
      { buffer: mp3Bytes, name: 'pattern.mp3', type: 'audio/mpeg' },
    );
    assert.equal(mp3Upload.status, 302);
    const mp3Id = Number(mp3Upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]);

    const stored = bundle.db
      .prepare(
        `SELECT id, sha256, waveform, fingerprint, fingerprint_source
           FROM tracks WHERE id IN (?, ?) ORDER BY id ASC`,
      )
      .all(wavId, mp3Id);
    assert.equal(stored.length, 2);
    assert.notEqual(stored[0].sha256, stored[1].sha256);

    for (const track of stored) {
      assert.equal(track.fingerprint_source, 'analyzed');
      const waveform = JSON.parse(track.waveform);
      assert.equal(waveform.length, 96);
      assert.ok(waveform.every((peak) => Number.isInteger(peak) && peak >= 0 && peak <= 100));
      assert.ok(waveform.some((peak) => peak > 0));

      const fingerprint = JSON.parse(track.fingerprint);
      assert.ok(fingerprint.length >= 4);
      assert.ok(
        fingerprint.every(
          (frame) =>
            Array.isArray(frame) &&
            frame.length === 9 &&
            frame.every((value) => Number.isFinite(value)),
        ),
      );
    }

    const [trackA, trackB] = [Math.min(wavId, mp3Id), Math.max(wavId, mp3Id)];
    const pair = bundle.db
      .prepare(
        'SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?',
      )
      .get(trackA, trackB);
    assert.ok(pair, 'the two encodings should form a similar pair');
    assert.ok(pair.score >= 0.85, `expected a strong match, got ${pair.score}`);
    assert.ok(pair.score < 0.999, `expected a non-exact transcode match, got ${pair.score}`);
    tracks.patternWavId = wavId;
    tracks.patternMp3Id = mp3Id;

    const library = await visitor.getPage('/');
    assert.match(library.html, /class="similar-banner"/);
    assert.match(library.html, /href="\/similar"/);
    assert.match(library.html, /<strong>\d+<\/strong> similar pairs? found/);

    const trackPage = await visitor.getPage(`/tracks/${wavId}`);
    assert.match(trackPage.html, /class="similar-banner"/);

    const similar = await visitor.getPage('/similar');
    assert.equal(similar.response.status, 200);
    assert.match(similar.html, /Pattern Original/);
    assert.match(similar.html, /Pattern Transcode/);
    assert.match(similar.html, /Similarity Test/);
    assert.match(similar.html, /<span class="similar-score">\d{1,3}%<\/span>/);
    assert.match(similar.html, /class="waveform"/);
    assert.match(similar.html, /<rect /);
    assert.match(similar.html, /class="nav-item is-active" href="\/similar"/);
    assert.doesNotMatch(similar.html, /class="similar-banner"/);

    const differentWav = makeWav({
      title: 'Different Tone',
      artist: 'Similarity Test',
      frequency: 963,
      seconds: 8,
    });
    const differentUpload = await visitor.postMultipart(
      '/upload',
      {
        _csrf: csrf,
        title: 'Different Tone',
        artist: 'Similarity Test',
      },
      { buffer: differentWav, name: 'different-tone.wav' },
    );
    assert.equal(differentUpload.status, 302);
    const differentId = Number(
      differentUpload.headers.get('location').match(/^\/tracks\/(\d+)/)[1],
    );

    const differentTrack = bundle.db
      .prepare('SELECT fingerprint_source FROM tracks WHERE id = ?')
      .get(differentId);
    assert.equal(differentTrack.fingerprint_source, 'analyzed');

    const pairsForDifferent = bundle.db
      .prepare(
        'SELECT track_a, track_b FROM track_similarities WHERE track_a = ? OR track_b = ?',
      )
      .all(differentId, differentId);
    const partners = new Set(
      pairsForDifferent.flatMap((pair) => [pair.track_a, pair.track_b]),
    );
    assert.ok(!partners.has(wavId), 'the unrelated tone must not pair with the WAV');
    assert.ok(!partners.has(mp3Id), 'the unrelated tone must not pair with the MP3');
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test('merge all only merges 100% matches and reports the plan', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const exactIds = [];

  for (const suffix of ['A', 'B', 'C']) {
    const wav = makeWav({
      title: `Exact ${suffix}`,
      artist: 'Exact Merge',
      frequency: 523,
      seconds: 3,
    });
    const upload = await visitor.postMultipart(
      '/upload',
      {
        _csrf: csrf,
        uploader_name: 'Exact Merge',
        title: `Exact ${suffix}`,
      },
      { buffer: wav, name: `exact-${suffix.toLowerCase()}.wav` },
    );
    assert.equal(upload.status, 302);
    exactIds.push(Number(upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]));
  }
  exactIds.sort((a, b) => a - b);

  const exactPlaceholders = exactIds.map(() => '?').join(', ');
  const exactPairs = bundle.db
    .prepare(
      `SELECT track_a, track_b, score
         FROM track_similarities
        WHERE track_a IN (${exactPlaceholders})
          AND track_b IN (${exactPlaceholders})`,
    )
    .all(...exactIds, ...exactIds);
  assert.equal(exactPairs.length, 3);
  assert.ok(exactPairs.every((pair) => pair.score >= 0.999));

  const patternA = Math.min(tracks.patternWavId, tracks.patternMp3Id);
  const patternB = Math.max(tracks.patternWavId, tracks.patternMp3Id);
  const patternBefore = bundle.db
    .prepare('SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?')
    .get(patternA, patternB);
  assert.ok(patternBefore && patternBefore.score < 0.999);

  for (const id of exactIds) {
    const download = await fetch(`${base}/tracks/${id}/download`);
    assert.equal(download.status, 200);
    await download.arrayBuffer();
  }

  const before = bundle.db
    .prepare(
      `SELECT id, stored_name FROM tracks
        WHERE id IN (${exactPlaceholders}) ORDER BY id ASC`,
    )
    .all(...exactIds);

  const similar = await visitor.getPage('/similar');
  assert.match(similar.html, /data-merge-all/);
  assert.match(similar.html, /data-exact-pairs="3"/);
  assert.match(similar.html, /data-exact-removals="2"/);
  assert.match(similar.html, /data-merge-pair/);
  assert.match(similar.html, /data-ignore-pair/);
  assert.match(similar.html, /data-confirm-dialog/);
  assert.match(similar.html, /data-confirm-submit/);
  assert.match(similar.html, />\s*Merge all\s*</);

  const pageCsrf = extractCsrf(similar.html);
  const unconfirmed = await visitor.postForm('/similar/merge-all', {
    _csrf: pageCsrf,
  });
  assert.equal(unconfirmed.status, 400);
  assert.match(await unconfirmed.text(), /Confirm this action/);

  const badCsrf = await visitor.postForm('/similar/merge-all', {
    _csrf: '0'.repeat(64),
    confirm: 'yes',
  });
  assert.equal(badCsrf.status, 403);

  const merged = await visitor.postForm('/similar/merge-all', {
    _csrf: pageCsrf,
    confirm: 'yes',
  });
  assert.equal(merged.status, 302);
  assert.equal(merged.headers.get('location'), '/similar?notice=merged-all');

  const remaining = bundle.db
    .prepare(
      `SELECT id, download_count FROM tracks
        WHERE id IN (${exactPlaceholders}) ORDER BY id ASC`,
    )
    .all(...exactIds);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, exactIds[0]);
  assert.equal(remaining[0].download_count, 3);

  for (const row of before.slice(1)) {
    assert.equal(
      fs.existsSync(path.join(tempDir, 'uploads', row.stored_name)),
      false,
      'the duplicate audio file should be removed',
    );
  }
  assert.ok(fs.existsSync(path.join(tempDir, 'uploads', before[0].stored_name)));

  const patternAfter = bundle.db
    .prepare('SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?')
    .get(patternA, patternB);
  assert.ok(patternAfter, 'a non-exact pair must not be merged by merge all');

  const afterPage = await visitor.getPage('/similar?notice=merged-all');
  assert.match(afterPage.html, /Exact duplicate tracks were merged/);
  assert.doesNotMatch(afterPage.html, /Exact B/);
  assert.doesNotMatch(afterPage.html, /Exact C/);
});

test('merging a pair keeps the older track and absorbs the duplicate', async () => {
  const keepId = Math.min(tracks.patternWavId, tracks.patternMp3Id);
  const removeId = Math.max(tracks.patternWavId, tracks.patternMp3Id);
  const keepBefore = bundle.db.prepare('SELECT * FROM tracks WHERE id = ?').get(keepId);
  const removeBefore = bundle.db.prepare('SELECT * FROM tracks WHERE id = ?').get(removeId);
  assert.ok(keepBefore);
  assert.ok(removeBefore);

  for (const id of [keepId, removeId]) {
    const download = await fetch(`${base}/tracks/${id}/download`);
    assert.equal(download.status, 200);
    await download.arrayBuffer();
  }

  const keepDownloads = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(keepId).download_count;
  const removeDownloads = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(removeId).download_count;

  bundle.db
    .prepare('UPDATE tracks SET album = ?, manual_bpm = ? WHERE id = ?')
    .run('Transcode Album', 95, removeId);

  const mergeSetId = Number(
    bundle.db
      .prepare('INSERT INTO sets (name, created_at, updated_at) VALUES (?, ?, ?)')
      .run('Merge Set', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      .lastInsertRowid,
  );
  bundle.db
    .prepare('INSERT INTO set_tracks (set_id, track_id, position, added_at) VALUES (?, ?, ?, ?)')
    .run(mergeSetId, removeId, 1, '2026-01-01T00:00:00.000Z');

  const similar = await visitor.getPage('/similar');
  const csrf = extractCsrf(similar.html);
  assert.match(similar.html, /data-merge-pair/);

  const unconfirmed = await visitor.postForm('/similar/merge', {
    _csrf: csrf,
    track_a: keepId,
    track_b: removeId,
  });
  assert.equal(unconfirmed.status, 400);

  const merged = await visitor.postForm('/similar/merge', {
    _csrf: csrf,
    confirm: 'yes',
    track_a: keepId,
    track_b: removeId,
  });
  assert.equal(merged.status, 302);
  assert.equal(merged.headers.get('location'), '/similar?notice=merged');

  const keepAfter = bundle.db.prepare('SELECT * FROM tracks WHERE id = ?').get(keepId);
  assert.ok(keepAfter);
  assert.equal(keepAfter.album, 'Transcode Album');
  assert.equal(keepAfter.manual_bpm, 95);
  assert.equal(keepAfter.download_count, keepDownloads + removeDownloads);
  assert.equal(bundle.db.prepare('SELECT id FROM tracks WHERE id = ?').get(removeId), undefined);
  assert.deepEqual(
    bundle.db
      .prepare('SELECT track_id, position FROM set_tracks WHERE set_id = ?')
      .all(mergeSetId),
    [{ track_id: keepId, position: 1 }],
    'set membership should transfer to the kept track',
  );

  assert.equal(
    fs.existsSync(path.join(tempDir, 'uploads', removeBefore.stored_name)),
    false,
    'the duplicate audio file should be removed',
  );
  assert.ok(fs.existsSync(path.join(tempDir, 'uploads', keepBefore.stored_name)));

  const pairAfter = bundle.db
    .prepare('SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?')
    .get(keepId, removeId);
  assert.equal(pairAfter, undefined);

  const afterPage = await visitor.getPage('/similar?notice=merged');
  assert.match(afterPage.html, /The tracks were merged/);
  assert.doesNotMatch(afterPage.html, /Pattern Transcode/);
});

test('hiding a match removes it from similar and merge all', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const ids = [];

  for (const suffix of ['A', 'B']) {
    const wav = makeWav({
      title: `Ignore ${suffix}`,
      artist: 'Ignore Test',
      frequency: 587,
      seconds: 3,
    });
    const upload = await visitor.postMultipart(
      '/upload',
      {
        _csrf: csrf,
        uploader_name: 'Ignore Test',
        title: `Ignore ${suffix}`,
      },
      { buffer: wav, name: `ignore-${suffix.toLowerCase()}.wav` },
    );
    assert.equal(upload.status, 302);
    ids.push(Number(upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]));
  }
  const [trackA, trackB] = ids.sort((a, b) => a - b);
  assert.ok(
    bundle.db
      .prepare('SELECT score FROM track_similarities WHERE track_a = ? AND track_b = ?')
      .get(trackA, trackB),
    'the fixture should be an exact pair',
  );

  const similar = await visitor.getPage('/similar');
  assert.match(similar.html, /data-ignore-pair/);
  assert.match(similar.html, /data-confirm-dialog/);
  assert.match(similar.html, /Ignore B/);
  const pageCsrf = extractCsrf(similar.html);

  const unconfirmed = await visitor.postForm('/similar/ignore', {
    _csrf: pageCsrf,
    track_a: trackA,
    track_b: trackB,
  });
  assert.equal(unconfirmed.status, 400);
  assert.match(await unconfirmed.text(), /Confirm this action/);

  const hidden = await visitor.postForm('/similar/ignore', {
    _csrf: pageCsrf,
    confirm: 'yes',
    track_a: trackA,
    track_b: trackB,
  });
  assert.equal(hidden.status, 302);
  assert.equal(hidden.headers.get('location'), '/similar?notice=ignored');

  const ignored = bundle.db
    .prepare('SELECT 1 AS found FROM ignored_similarities WHERE track_a = ? AND track_b = ?')
    .get(trackA, trackB);
  assert.ok(ignored);

  const afterPage = await visitor.getPage('/similar?notice=ignored');
  assert.match(afterPage.html, /That match is hidden from Similar/);
  assert.doesNotMatch(afterPage.html, /Ignore A/);
  assert.doesNotMatch(afterPage.html, /Ignore B/);

  const visiblePairs = bundle.db
    .prepare(
      `SELECT COUNT(*) AS count
         FROM track_similarities s
        WHERE NOT EXISTS (
              SELECT 1 FROM ignored_similarities i
               WHERE i.track_a = s.track_a AND i.track_b = s.track_b
            )`,
    )
    .get().count;
  const library = await visitor.getPage('/');
  if (visiblePairs > 0) {
    assert.match(
      library.html,
      new RegExp(`<strong>${visiblePairs}</strong> similar`),
    );
  } else {
    assert.doesNotMatch(library.html, /similar-banner/);
  }

  const mergeAll = await visitor.postForm('/similar/merge-all', {
    _csrf: pageCsrf,
    confirm: 'yes',
  });
  assert.equal(mergeAll.status, 302);
  assert.ok(
    bundle.db.prepare('SELECT id FROM tracks WHERE id = ?').get(trackA),
    'merge all must leave ignored tracks alone',
  );
  assert.ok(
    bundle.db.prepare('SELECT id FROM tracks WHERE id = ?').get(trackB),
    'merge all must leave ignored tracks alone',
  );
});

test('beat analysis derives BPM from the audio instead of tags', async () => {
  const beatWav = makeBeatWav({ bpm: 120, seconds: 20 });
  const csrf = await visitor.csrfFrom('/upload');
  const upload = await visitor.postMultipart(
    '/upload',
    { _csrf: csrf, uploader_name: 'Beat Test' },
    { buffer: beatWav, name: 'beat-120.wav' },
  );

  assert.equal(upload.status, 302);
  const id = Number(upload.headers.get('location').match(/^\/tracks\/(\d+)/)[1]);
  await waitFor(
    () => {
      const row = bundle.db
        .prepare('SELECT bpm_source FROM tracks WHERE id = ?')
        .get(id);
      return row?.bpm_source !== null;
    },
    { label: 'BPM detection' },
  );
  const stored = bundle.db
    .prepare('SELECT bpm, bpm_source FROM tracks WHERE id = ?')
    .get(id);
  assert.equal(stored.bpm_source, 'analyzed');
  assert.ok(
    Math.abs(stored.bpm - 120) <= 2,
    `expected an analyzed BPM near 120, got ${stored.bpm}`,
  );

  const page = await visitor.getPage(`/tracks/${id}`);
  assert.match(
    page.html,
    /<span class="bpm-value">\s*\d+(?:\.\d)?\s*<\/span>/,
  );
  assert.match(page.html, /audio\/wav/);
});

test('embedded BPM tags take priority over audio analysis', async () => {
  const tempFile = path.join(tempDir, `tag-priority-${crypto.randomUUID()}`);
  const wavPath = `${tempFile}.wav`;
  const mp3Path = `${tempFile}.mp3`;
  fs.writeFileSync(wavPath, makeBeatWav({ bpm: 128, seconds: 20 }));

  const converted = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    wavPath,
    '-metadata',
    'TBPM=100',
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '128k',
    mp3Path,
  ]);
  fs.rmSync(wavPath, { force: true });
  assert.equal(converted.status, 0, converted.stderr?.toString());

  try {
    const csrf = await visitor.csrfFrom('/upload');
    const upload = await visitor.postMultipart(
      '/upload',
      { _csrf: csrf, uploader_name: 'Tag Priority' },
      { buffer: fs.readFileSync(mp3Path), name: 'tag-priority.mp3', type: 'audio/mpeg' },
      { json: true },
    );
    assert.equal(upload.status, 200);
    const payload = await upload.json();
    assert.equal(payload.ok, true);

    const stored = bundle.db
      .prepare('SELECT bpm, bpm_source FROM tracks WHERE id = ?')
      .get(payload.track.id);
    assert.equal(stored.bpm_source, 'tag');
    assert.equal(stored.bpm, 100);
  } finally {
    fs.rmSync(mp3Path, { force: true });
  }
});

test('large files can be uploaded in resumable chunks', async () => {
  const chunkedWav = makeBeatWav({ bpm: 128, seconds: 20 });
  const csrf = await visitor.csrfFrom('/upload');

  const initResponse = await visitor.postFormJson('/upload/init', {
    _csrf: csrf,
    filename: 'chunked-128.wav',
    size: String(chunkedWav.length),
  });
  assert.equal(initResponse.status, 200);
  const init = await initResponse.json();
  assert.equal(init.ok, true);
  assert.equal(init.chunkSize, 100 * 1024);
  assert.equal(init.totalChunks, Math.ceil(chunkedWav.length / (100 * 1024)));

  for (let index = 0; index < init.totalChunks; index += 1) {
    const start = index * init.chunkSize;
    const end = Math.min(start + init.chunkSize, chunkedWav.length);
    const chunk = await visitor.postMultipart(
      '/upload/chunk',
      { _csrf: csrf, uploadId: init.uploadId, index: String(index) },
      {
        buffer: chunkedWav.subarray(start, end),
        name: 'chunk.part',
        type: 'application/octet-stream',
      },
      { fieldName: 'chunk', json: true },
    );
    assert.equal(chunk.status, 200, `chunk ${index} failed`);
    assert.equal((await chunk.json()).ok, true);
  }

  const completeResponse = await visitor.postFormJson('/upload/complete', {
    _csrf: csrf,
    uploadId: init.uploadId,
    uploader_name: 'Chunk Test',
  });
  assert.equal(completeResponse.status, 200);
  const completed = await completeResponse.json();
  assert.equal(completed.ok, true);
  assert.equal(completed.duplicate, false);
  assert.match(completed.track.url, /^\/tracks\/\d+$/);

  const completedId = Number(completed.track.url.split('/').pop());
  await waitFor(
    () => {
      const row = bundle.db
        .prepare('SELECT bpm_source FROM tracks WHERE id = ?')
        .get(completedId);
      return row?.bpm_source !== null;
    },
    { label: 'chunked BPM detection' },
  );

  const retryResponse = await visitor.postFormJson('/upload/complete', {
    _csrf: csrf,
    uploadId: init.uploadId,
  });
  assert.equal(retryResponse.status, 200);
  const retried = await retryResponse.json();
  assert.equal(retried.track.url, completed.track.url);

  const page = await visitor.getPage(completed.track.url);
  assert.match(page.html, /Chunk Test|Chunked Test/);
  assert.match(page.html, /<span class="bpm-value">\s*\d+(?:\.\d)?\s*<\/span>/);
});

test('sets can be built, sorted by BPM and manually overridden', async () => {
  const csrf = await visitor.csrfFrom('/sets');
  const setId = await createSet('Warmup', csrf);

  const unknown = insertTrackFixture({
    title: 'Unknown Tempo',
    artist: 'Mystery',
    bpmSource: 'none',
  }).id;
  const fast = insertTrackFixture({
    title: 'Fast One',
    artist: 'Tempo',
    bpm: 170,
    bpmSource: 'tag',
  }).id;
  const tieB = insertTrackFixture({
    title: 'Tie B',
    artist: 'Same Tempo',
    bpm: 120,
    bpmSource: 'tag',
  }).id;
  const slow = insertTrackFixture({
    title: 'Ninety',
    artist: 'Tempo',
    bpm: 90,
    bpmSource: 'tag',
  }).id;
  const overridden = insertTrackFixture({
    title: 'Manual Low',
    artist: 'Tempo',
    bpm: 200,
    bpmSource: 'tag',
    manualBpm: 80,
  }).id;
  const tieA = insertTrackFixture({
    title: 'Tie A',
    artist: 'Same Tempo',
    bpm: 120,
    bpmSource: 'tag',
  }).id;

  for (const trackId of [unknown, fast, tieB, slow, overridden, tieA]) {
    await addTrackToSet(setId, trackId, csrf);
  }

  const page = await visitor.getPage(`/sets/${setId}`);
  assert.equal(page.response.status, 200);
  assert.match(page.html, /Warmup/);
  assert.match(page.html, /Sorted by BPM/);
  assert.match(page.html, /id="bpm-\d+"/);

  const expectedOrder = ['Manual Low', 'Ninety', 'Tie B', 'Tie A', 'Fast One', 'Unknown Tempo'];
  const positions = expectedOrder.map((title) => page.html.indexOf(title));
  assert.ok(positions.every((index) => index >= 0), 'all set tracks should render');
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
    'set tracks should be sorted by BPM with stable ties',
  );
  assert.match(page.html, /value="80"/);

  const list = await visitor.getPage('/sets');
  assert.match(list.html, /Warmup/);
  assert.match(list.html, /6 tracks/);

  // Manual overrides win over the cached tag value and can move a track.
  const override = await visitor.postForm(`/sets/${setId}/bpm`, {
    _csrf: csrf,
    track_id: String(tieA),
    bpm: '60',
  });
  assert.equal(override.status, 302);
  let stored = bundle.db
    .prepare('SELECT manual_bpm FROM tracks WHERE id = ?')
    .get(tieA);
  assert.equal(stored.manual_bpm, 60);

  const reordered = await visitor.getPage(`/sets/${setId}`);
  assert.ok(
    reordered.html.indexOf('Tie A') < reordered.html.indexOf('Manual Low'),
    'a 60 BPM manual override should sort before an 80 BPM track',
  );

  // Clearing the override returns to the cached BPM.
  const cleared = await visitor.postForm(`/sets/${setId}/bpm`, {
    _csrf: csrf,
    track_id: String(tieA),
    bpm: '',
  });
  assert.equal(cleared.status, 302);
  stored = bundle.db.prepare('SELECT manual_bpm FROM tracks WHERE id = ?').get(tieA);
  assert.equal(stored.manual_bpm, null);

  const removed = await visitor.postForm(`/sets/${setId}/remove`, {
    _csrf: csrf,
    track_id: String(tieB),
  });
  assert.equal(removed.status, 302);
  const membership = bundle.db
    .prepare('SELECT 1 AS found FROM set_tracks WHERE set_id = ? AND track_id = ?')
    .get(setId, tieB);
  assert.equal(membership, undefined);

  const renamed = await visitor.postForm(`/sets/${setId}/rename`, {
    _csrf: csrf,
    name: 'Peak Time',
  });
  assert.equal(renamed.status, 302);
  const renamedPage = await visitor.getPage(`/sets/${setId}`);
  assert.match(renamedPage.html, /Peak Time/);
});

test('a set can add every library song at once', async () => {
  const csrf = await visitor.csrfFrom('/sets');
  const setId = await createSet('Everything', csrf);
  const seed = insertTrackFixture({
    title: 'Seed Track',
    artist: 'All Songs',
    bpm: 110,
    bpmSource: 'tag',
  });
  const other = insertTrackFixture({
    title: 'Other Track',
    artist: 'All Songs',
    bpm: 120,
    bpmSource: 'tag',
  });
  await addTrackToSet(setId, seed.id, csrf);

  const before = await visitor.getPage(`/sets/${setId}`);
  assert.match(before.html, new RegExp(`action="/sets/${setId}/tracks/all"`));
  assert.match(before.html, /Add all songs/);

  const total = bundle.db.prepare('SELECT COUNT(*) AS count FROM tracks').get().count;
  const response = await visitor.postForm(`/sets/${setId}/tracks/all`, {
    _csrf: csrf,
  });
  assert.equal(response.status, 302);

  const members = bundle.db
    .prepare('SELECT track_id, position FROM set_tracks WHERE set_id = ? ORDER BY position')
    .all(setId);
  assert.equal(members.length, total);
  assert.equal(new Set(members.map((member) => member.track_id)).size, total);
  assert.deepEqual(
    members.map((member) => member.position),
    Array.from({ length: total }, (_, index) => index + 1),
  );

  // Adding all again is idempotent.
  const repeat = await visitor.postForm(`/sets/${setId}/tracks/all`, {
    _csrf: csrf,
  });
  assert.equal(repeat.status, 302);
  assert.equal(
    bundle.db
      .prepare('SELECT COUNT(*) AS count FROM set_tracks WHERE set_id = ?')
      .get(setId).count,
    total,
  );

  const after = await visitor.getPage(`/sets/${setId}`);
  assert.match(after.html, /<button[^>]*disabled[^>]*>\s*All added<\/button>/);

  const deleted = await visitor.postForm(`/sets/${setId}/delete`, {
    _csrf: csrf,
    confirm: 'yes',
  });
  assert.equal(deleted.status, 302);
});

test('set downloads stream a sanitized BPM-ordered zip without changing originals', async () => {
  const csrf = await visitor.csrfFrom('/sets');
  const setId = await createSet('Road / Trip?', csrf);

  const unknown = insertTrackFixture({
    title: 'Mystery',
    artist: 'Unknown?',
    bpmSource: 'none',
    originalName: 'three.wav',
  });
  const middle = insertTrackFixture({
    title: 'C*D',
    artist: 'A:B',
    bpm: 120,
    bpmSource: 'tag',
    originalName: 'two.wav',
  });
  const tie = insertTrackFixture({
    title: 'Tie C',
    artist: 'A:B',
    bpm: 120,
    bpmSource: 'tag',
    originalName: 'tie.wav',
  });
  const first = insertTrackFixture({
    title: "Don't / Stop?",
    artist: 'AC/DC',
    bpm: 92,
    bpmSource: 'tag',
    originalName: 'one?.wav',
  });

  for (const track of [unknown, middle, tie, first]) {
    await addTrackToSet(setId, track.id, csrf);
  }

  const before = new Map(
    [first, middle, tie, unknown].map((track) => [
      track.storedName,
      fs.readFileSync(path.join(bundle.config.uploadsDir, track.storedName)),
    ]),
  );
  const countBefore = bundle.db
    .prepare('SELECT SUM(download_count) AS count FROM tracks WHERE id IN (?, ?, ?, ?)')
    .get(first.id, middle.id, tie.id, unknown.id).count;

  const response = await fetch(`${base}/sets/${setId}/download`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.match(response.headers.get('content-disposition'), /Road Trip\.zip/);

  const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
  const entries = zip.getEntries();
  assert.deepEqual(
    entries.map((entry) => entry.entryName),
    [
      "Road Trip/01-092BPM-ACDC-Don'tStop.wav",
      'Road Trip/02-120BPM-AB-CD.wav',
      'Road Trip/03-120BPM-AB-TieC.wav',
      'Road Trip/04----BPM-Unknown-Mystery.wav',
    ],
  );
  for (const entry of entries) {
    assert.doesNotMatch(entry.entryName.split('/').pop(), /\s/);
  }
  assert.ok(entries[0].getData().equals(first.buffer));
  assert.ok(entries[1].getData().equals(middle.buffer));
  assert.ok(entries[2].getData().equals(tie.buffer));
  assert.ok(entries[3].getData().equals(unknown.buffer));

  for (const [storedName, contents] of before) {
    assert.ok(
      fs.readFileSync(path.join(bundle.config.uploadsDir, storedName)).equals(contents),
      'downloading a set must not modify the original file',
    );
  }

  const countAfter = bundle.db
    .prepare('SELECT SUM(download_count) AS count FROM tracks WHERE id IN (?, ?, ?, ?)')
    .get(first.id, middle.id, tie.id, unknown.id).count;
  assert.equal(countAfter, countBefore + 4);

  const head = await fetch(`${base}/sets/${setId}/download`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'application/zip');
  const countAfterHead = bundle.db
    .prepare('SELECT SUM(download_count) AS count FROM tracks WHERE id IN (?, ?, ?, ?)')
    .get(first.id, middle.id, tie.id, unknown.id).count;
  assert.equal(countAfterHead, countAfter);
});

test('adding a track lazily detects and caches its BPM', async () => {
  const csrf = await visitor.csrfFrom('/sets');
  const setId = await createSet('Detection', csrf);
  const beat = insertTrackFixture({
    title: 'Lazy Beat',
    artist: 'Detector',
    originalName: 'lazy-beat.wav',
    buffer: makeBeatWav({ bpm: 120, seconds: 20 }),
  });

  await addTrackToSet(setId, beat.id, csrf);
  await waitFor(
    () => {
      const row = bundle.db
        .prepare('SELECT bpm_source FROM tracks WHERE id = ?')
        .get(beat.id);
      return row?.bpm_source !== null;
    },
    { label: 'lazy set BPM detection' },
  );

  const stored = bundle.db
    .prepare('SELECT bpm, bpm_source FROM tracks WHERE id = ?')
    .get(beat.id);
  assert.equal(stored.bpm_source, 'analyzed');
  assert.ok(Math.abs(stored.bpm - 120) <= 2);

  const status = await visitor.request(`/sets/${setId}/status`);
  assert.equal(status.status, 200);
  const statusPayload = await status.json();
  assert.deepEqual(statusPayload, { ok: true, pending: 0 });

  const page = await visitor.getPage(`/sets/${setId}`);
  assert.match(page.html, /Lazy Beat/);
  assert.match(page.html, /value="\d+(?:\.\d)?"/);

  const wrongConfirm = await visitor.postForm(`/sets/${setId}/delete`, {
    _csrf: csrf,
    confirm: '',
  });
  assert.equal(wrongConfirm.status, 400);

  const deleted = await visitor.postForm(`/sets/${setId}/delete`, {
    _csrf: csrf,
    confirm: 'yes',
  });
  assert.equal(deleted.status, 302);
  const gone = await visitor.getPage(`/sets/${setId}`);
  assert.equal(gone.response.status, 404);
  assert.equal(
    bundle.db
      .prepare('SELECT COUNT(*) AS count FROM set_tracks WHERE set_id = ?')
      .get(setId).count,
    0,
    'deleting a set should remove its memberships',
  );
  assert.ok(bundle.db.prepare('SELECT id FROM tracks WHERE id = ?').get(beat.id));
  assert.ok(fs.existsSync(path.join(bundle.config.uploadsDir, beat.storedName)));
});

test('set mutations require a CSRF token', async () => {
  const response = await visitor.postForm('/sets', { name: 'No token' });
  assert.equal(response.status, 403);
});

test('selected tracks download together as a zip archive', async () => {
  const first = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.taggedId).download_count;
  const second = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.coverId).download_count;

  const response = await fetch(
    `${base}/tracks/bulk-download?ids=${tracks.taggedId},${tracks.coverId}`,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.match(response.headers.get('content-disposition'), /^attachment;/);
  assert.match(response.headers.get('content-disposition'), /crate-selection\.zip/);

  const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
  const entries = new Map(zip.getEntries().map((entry) => [entry.entryName, entry.getData()]));
  assert.deepEqual([...entries.keys()].sort(), ['cover-fixture.mp3', 'tagged.wav']);
  assert.ok(entries.get('tagged.wav').equals(taggedWav));
  assert.ok(entries.get('cover-fixture.mp3').equals(coverMp3));

  const updatedFirst = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.taggedId).download_count;
  const updatedSecond = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.coverId).download_count;
  assert.equal(updatedFirst, first + 1);
  assert.equal(updatedSecond, second + 1);

  const library = await fetch(`${base}/`);
  const html = await library.text();
  assert.match(html, /data-bulk-bar/);
  assert.match(html, /data-bulk-limit="200"/);
  assert.match(html, /data-bulk-download/);
  assert.match(html, /<a[^>]*data-bulk-download[^>]*data-download(?=[\s>])[^>]*>/);
  assert.match(html, /<span data-download-label>Download selected<\/span>/);
  assert.match(html, /<span data-download-icon>/);
  assert.match(html, /<span data-download-check hidden>/);
  assert.match(html, /Shift-click to select/);
});

test('download all bundles every available track', async () => {
  const total = bundle.db.prepare('SELECT COUNT(*) AS count FROM tracks').get().count;
  assert.ok(total > 2, 'the fixture should contain several tracks');

  const countFor = (id) =>
    bundle.db.prepare('SELECT download_count FROM tracks WHERE id = ?').get(id)
      .download_count;
  const taggedBefore = countFor(tracks.taggedId);
  const coverBefore = countFor(tracks.coverId);

  const response = await fetch(`${base}/tracks/download-all`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.match(response.headers.get('content-disposition'), /^attachment;/);
  assert.match(response.headers.get('content-disposition'), /crate-library\.zip/);

  const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
  const entries = new Map(zip.getEntries().map((entry) => [entry.entryName, entry.getData()]));
  assert.equal(entries.size, total);
  assert.ok(entries.get('tagged.wav').equals(taggedWav));
  assert.ok(entries.get('cover-fixture.mp3').equals(coverMp3));
  assert.equal(countFor(tracks.taggedId), taggedBefore + 1);
  assert.equal(countFor(tracks.coverId), coverBefore + 1);

  const head = await fetch(`${base}/tracks/download-all`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'application/zip');
  assert.equal(countFor(tracks.taggedId), taggedBefore + 1);

  const library = await fetch(`${base}/`);
  const html = await library.text();
  assert.match(
    html,
    /<a[^>]*href="\/tracks\/download-all"[^>]*data-download(?=[\s>])[^>]*>/,
  );
  assert.match(html, /<span data-download-label>Download all<\/span>/);
});

test('bulk download rejects empty or unknown selections', async () => {
  const empty = await fetch(`${base}/tracks/bulk-download`);
  assert.equal(empty.status, 400);
  assert.match(await empty.text(), /Select at least one track/);

  const invalid = await fetch(`${base}/tracks/bulk-download?ids=abc,xyz`);
  assert.equal(invalid.status, 400);

  const missing = await fetch(`${base}/tracks/bulk-download?ids=999999`);
  assert.equal(missing.status, 404);
});

test('bulk download rejects oversized selections instead of truncating them', async () => {
  const ids = Array.from({ length: 201 }, (_, index) => index + 1).join(',');
  const tooMany = await fetch(`${base}/tracks/bulk-download?ids=${ids}`);
  assert.equal(tooMany.status, 400);
  assert.match(await tooMany.text(), /up to 200 files/);

  const headTooMany = await fetch(`${base}/tracks/bulk-download?ids=${ids}`, {
    method: 'HEAD',
  });
  assert.equal(headTooMany.status, 400);

  // Exactly at the limit is still accepted.
  const atLimit = Array.from({ length: 200 }, (_, index) => index + 1).join(',');
  const accepted = await fetch(`${base}/tracks/bulk-download?ids=${atLimit}`);
  assert.equal(accepted.status, 200);
  await accepted.arrayBuffer();

  // Duplicates collapse before the limit applies, so repeating one ID is
  // still a valid single-file selection.
  const repeated = Array.from({ length: 250 }, () => tracks.taggedId).join(',');
  const response = await fetch(`${base}/tracks/bulk-download?ids=${repeated}`);
  assert.equal(response.status, 200);
  const zip = new AdmZip(Buffer.from(await response.arrayBuffer()));
  assert.equal(zip.getEntries().length, 1);
});

test('accepts a full 150-file batch one request at a time', async () => {
  const csrf = await visitor.csrfFrom('/upload');

  for (let index = 1; index <= 150; index += 1) {
    const wav = makeWav({
      title: `Many Files ${index}`,
      artist: 'Batch Artist',
      frequency: 300 + index,
      seconds: 1,
    });
    const response = await visitor.postMultipart(
      '/upload',
      { _csrf: csrf, uploader_name: 'Many Files' },
      { buffer: wav, name: `many-${String(index).padStart(3, '0')}.wav` },
      { json: true },
    );
    const payload = await response.json();
    assert.equal(response.status, 200, `file ${index} failed: ${JSON.stringify(payload)}`);
    assert.equal(payload.ok, true);
  }

  const count = bundle.db
    .prepare("SELECT COUNT(*) AS count FROM tracks WHERE uploader_name = 'Many Files'")
    .get().count;
  assert.equal(count, 150);
});

test('there is no delete endpoint and no account tables', async () => {
  const tables = bundle.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.ok(tables.includes('tracks'));
  assert.ok(tables.includes('track_similarities'));
  assert.ok(tables.includes('ignored_similarities'));
  assert.ok(tables.includes('sets'));
  assert.ok(tables.includes('set_tracks'));
  assert.ok(!tables.includes('users'), 'users table should be gone');
  assert.ok(!tables.includes('sessions'), 'sessions table should be gone');

  const columns = bundle.db.pragma('table_info(tracks)').map((column) => column.name);
  assert.ok(columns.includes('uploader_name'));
  assert.ok(columns.includes('bpm'));
  assert.ok(columns.includes('bpm_source'));
  assert.ok(columns.includes('manual_bpm'));
  assert.ok(columns.includes('waveform'));
  assert.ok(columns.includes('fingerprint'));
  assert.ok(columns.includes('fingerprint_source'));
  assert.ok(!columns.includes('uploader_id'));

  const version = bundle.db.pragma('user_version', { simple: true });
  assert.equal(version, 7);

  const csrf = await visitor.csrfFrom('/upload');
  const deletion = await fetch(`${base}/tracks/${tracks.taggedId}/delete`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: [...visitor.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; '),
    },
    body: new URLSearchParams({ _csrf: csrf }).toString(),
    redirect: 'manual',
  });
  assert.equal(deletion.status, 404);

  const stillThere = await fetch(`${base}/tracks/${tracks.taggedId}`);
  assert.equal(stillThere.status, 200);
});

test('unknown pages and tracks return 404', async () => {
  const missingPage = await fetch(`${base}/nope`);
  assert.equal(missingPage.status, 404);
  assert.match(await missingPage.text(), /Page not found/);

  const admin = await fetch(`${base}/admin`);
  assert.equal(admin.status, 404);

  const missingTrack = await fetch(`${base}/tracks/999999`);
  assert.equal(missingTrack.status, 404);

  const missingDownload = await fetch(`${base}/tracks/999999/download`);
  assert.equal(missingDownload.status, 404);

  const missingStream = await fetch(`${base}/tracks/999999/stream`);
  assert.equal(missingStream.status, 404);
});

test('the database and files live under the configured data directory', () => {
  assert.ok(fs.existsSync(path.join(tempDir, 'crate.db')));
  assert.ok(fs.existsSync(path.join(tempDir, 'uploads')));
  assert.ok(fs.existsSync(path.join(tempDir, 'tmp')));

  function collectFiles(dir) {
    const result = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) result.push(...collectFiles(fullPath));
      else result.push(fullPath);
    }
    return result;
  }

  const temporaryFiles = collectFiles(path.join(tempDir, 'tmp')).filter((file) =>
    /\.(upload|assembled)$/.test(file),
  );
  assert.deepEqual(temporaryFiles, []);

  const chunksDir = path.join(tempDir, 'tmp', 'chunks');
  if (fs.existsSync(chunksDir)) {
    assert.equal(fs.readdirSync(chunksDir).length, 0);
  }
});

test('malformed CSRF tokens are rejected with a 403, not a server error', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const malformed = `${csrf.slice(0, 63)}é`;

  const init = await visitor.postFormJson('/upload/init', {
    _csrf: malformed,
    filename: 'bad-token.wav',
    size: '100',
  });
  assert.equal(init.status, 403);
  assert.equal((await init.json()).ok, false);

  const upload = await visitor.postMultipart(
    '/upload',
    { _csrf: malformed },
    { buffer: taggedWav, name: 'bad-token.wav' },
    { json: true },
  );
  assert.equal(upload.status, 403);
  assert.equal((await upload.json()).ok, false);

  const complete = await visitor.postFormJson('/upload/complete', {
    _csrf: malformed,
    uploadId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  });
  assert.equal(complete.status, 403);
  assert.equal((await complete.json()).ok, false);
});

test('upload completion rejects an unparsed body without a server error', async () => {
  const response = await fetch(`${base}/upload/complete`, { method: 'POST' });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).ok, false);
});

test('non-audio MIME types are never served inline', async () => {
  const evilHtml = Buffer.from('<!doctype html><script>alert(1)</script>', 'utf8');
  const storedName = 'legacy-danger.html';
  fs.writeFileSync(path.join(bundle.config.uploadsDir, storedName), evilHtml);
  fs.writeFileSync(path.join(bundle.config.coversDir, storedName), evilHtml);

  const inserted = bundle.db
    .prepare(
      `INSERT INTO tracks
         (title, artist, original_name, stored_name, cover_name, mime_type,
          size_bytes, sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'Legacy Danger',
      'Unknown',
      'legacy-danger.html',
      storedName,
      storedName,
      'text/html',
      evilHtml.length,
      'c'.repeat(64),
      new Date().toISOString(),
    );
  const id = Number(inserted.lastInsertRowid);

  const stream = await fetch(`${base}/tracks/${id}/stream`);
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('content-type'), 'application/octet-stream');
  assert.match(stream.headers.get('content-disposition'), /^attachment;/);
  assert.ok(Buffer.from(await stream.arrayBuffer()).equals(evilHtml));

  const download = await fetch(`${base}/tracks/${id}/download`);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  await download.arrayBuffer();

  const cover = await fetch(`${base}/tracks/${id}/cover`);
  assert.equal(cover.status, 404);
});

test('inconsistent chunk manifests are rejected', async () => {
  const csrf = await visitor.csrfFrom('/upload');
  const uploadId = '11111111-1111-4111-8111-111111111111';
  const directory = path.join(bundle.config.chunksDir, uploadId);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'manifest.json'),
    JSON.stringify({
      id: uploadId,
      filename: 'inconsistent.wav',
      size: 1000,
      chunkSize: 100,
      totalChunks: 1,
      createdAt: new Date().toISOString(),
    }),
  );

  const response = await visitor.postFormJson('/upload/complete', {
    _csrf: csrf,
    uploadId,
  });

  assert.equal(response.status, 404);
  assert.equal((await response.json()).ok, false);
});

test('HEAD requests do not count as downloads', async () => {
  const before = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.taggedId).download_count;

  const download = await fetch(`${base}/tracks/${tracks.taggedId}/download`, {
    method: 'HEAD',
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-length'), String(taggedWav.length));

  const after = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.taggedId).download_count;
  assert.equal(after, before);

  const bulkBefore = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.coverId).download_count;
  const bulk = await fetch(
    `${base}/tracks/bulk-download?ids=${tracks.taggedId},${tracks.coverId}`,
    { method: 'HEAD' },
  );
  assert.equal(bulk.status, 200);
  assert.equal(bulk.headers.get('content-type'), 'application/zip');
  const bulkAfter = bundle.db
    .prepare('SELECT download_count FROM tracks WHERE id = ?')
    .get(tracks.coverId).download_count;
  assert.equal(bulkAfter, bulkBefore);
});
