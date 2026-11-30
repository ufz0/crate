import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  contentDisposition,
  coverMimeType,
  safeAudioMimeType,
  safeDownloadName,
} from '../src/audio.js';
import { isValidCsrf, parseCookies } from '../src/security.js';

test('CSRF comparison rejects malformed tokens without throwing', () => {
  const token = 'a'.repeat(64);

  assert.equal(isValidCsrf({ cookies: { crate_csrf: token }, body: { _csrf: token } }), true);
  assert.equal(
    isValidCsrf({
      cookies: { crate_csrf: token },
      body: { _csrf: `${token.slice(0, 63)}é` },
    }),
    false,
  );
  assert.equal(
    isValidCsrf({ cookies: { crate_csrf: token }, body: { _csrf: 'g'.repeat(64) } }),
    false,
  );
  assert.equal(isValidCsrf({ cookies: { crate_csrf: token }, body: {} }), false);
  assert.equal(isValidCsrf({ cookies: {}, body: { _csrf: token } }), false);
  assert.equal(isValidCsrf({}), false);
});

test('cookie parsing keeps __proto__ as a normal key', () => {
  const cookies = parseCookies('__proto__=polluted; crate_csrf=abc');

  assert.equal(Object.getPrototypeOf(cookies), null);
  assert.equal(cookies.__proto__, 'polluted');
  assert.equal(cookies.crate_csrf, 'abc');
  assert.equal({}.polluted, undefined);
});

test('long filenames with emoji stay well-formed for response headers', () => {
  const raw = `${'a'.repeat(195)}😀.wav`;
  const safe = safeDownloadName(raw);

  assert.ok(safe.length <= 200);
  for (let index = 0; index < safe.length; index += 1) {
    const code = safe.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = safe.charCodeAt(index + 1);
      assert.ok(
        next >= 0xdc00 && next <= 0xdfff,
        'a high surrogate must be followed by a low surrogate',
      );
    }
  }
  assert.doesNotThrow(() => contentDisposition(raw));
});

test('only whitelisted audio and cover MIME types are accepted', () => {
  assert.equal(safeAudioMimeType('audio/mpeg'), 'audio/mpeg');
  assert.equal(safeAudioMimeType('AUDIO/WAV'), 'audio/wav');
  assert.equal(safeAudioMimeType('text/html'), 'application/octet-stream');
  assert.equal(safeAudioMimeType('audio/mpeg; charset=utf-8'), 'application/octet-stream');
  assert.equal(safeAudioMimeType('text/html', 'audio/flac'), 'audio/flac');

  assert.equal(coverMimeType('cover.PNG'), 'image/png');
  assert.equal(coverMimeType('cover.jpeg'), 'image/jpeg');
  assert.equal(coverMimeType('cover.svg'), null);
  assert.equal(coverMimeType('cover'), null);
});
