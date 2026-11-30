import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseFile } from 'music-metadata';
import { cleanText } from './security.js';

export const AUDIO_TYPES = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wma: 'audio/x-ms-wma',
  aiff: 'audio/aiff',
  aif: 'audio/aiff',
};

export const SUPPORTED_EXTENSIONS = Object.keys(AUDIO_TYPES);

const COVER_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const COVER_MIME_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const AUDIO_MIME_TYPES = new Set(Object.values(AUDIO_TYPES));

export function extensionOf(filename) {
  return path.extname(String(filename ?? '')).slice(1).toLowerCase();
}

export function mimeForExtension(ext) {
  return AUDIO_TYPES[String(ext).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Return the first candidate that is a known audio MIME type, otherwise
 * application/octet-stream. Older databases may contain arbitrary MIME types;
 * never serve those inline because a text/html or SVG response would execute
 * on the app's own origin.
 */
export function safeAudioMimeType(...values) {
  for (const value of values) {
    const candidate = String(value ?? '').trim().toLowerCase();
    if (AUDIO_MIME_TYPES.has(candidate)) return candidate;
  }
  return 'application/octet-stream';
}

export function coverMimeType(filename) {
  return COVER_MIME_TYPES[extensionOf(filename)] ?? null;
}

/**
 * Cheap structural check of the first bytes. The extension is chosen by the
 * browser, so never trust it alone.
 */
export function looksLikeAudio(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const ascii = (start, end) => buffer.subarray(start, end).toString('latin1');

  switch (String(ext).toLowerCase()) {
    case 'mp3':
      return ascii(0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
    case 'flac':
      return ascii(0, 4) === 'fLaC';
    case 'wav':
      return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE';
    case 'ogg':
    case 'oga':
    case 'opus':
      return ascii(0, 4) === 'OggS';
    case 'm4a':
      return ascii(4, 8) === 'ftyp';
    case 'aac':
      return ascii(4, 8) === 'ftyp' || (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0);
    case 'aiff':
    case 'aif':
      return ascii(0, 4) === 'FORM' && ['AIFF', 'AIFC'].includes(ascii(8, 12));
    case 'wma': {
      const guid = buffer.subarray(0, 16).toString('hex');
      return guid === '3026b2758e66cf11a6d900aa0062ce6c';
    }
    default:
      return false;
  }
}

export async function readAudioMetadata(filePath) {
  try {
    const parsed = await parseFile(filePath, { duration: true, skipCovers: false });
    const common = parsed.common ?? {};
    const rawPicture = Array.isArray(common.picture) ? common.picture[0] : null;
    let picture = null;
    if (rawPicture?.data) {
      const mime = String(rawPicture.format ?? '').toLowerCase();
      const bytes = Buffer.isBuffer(rawPicture.data)
        ? rawPicture.data
        : Buffer.from(rawPicture.data);
      if (COVER_TYPES[mime] && bytes.length > 0 && bytes.length <= 8 * 1024 * 1024) {
        picture = { data: bytes, mime, extension: COVER_TYPES[mime] };
      }
    }
    const genreList = Array.isArray(common.genres)
      ? common.genres
      : Array.isArray(common.genre)
        ? common.genre
        : [];
    const bpm = Number(common.bpm);
    return {
      title: cleanText(common.title, 200),
      artist: cleanText(common.artist || common.albumartist, 200),
      album: cleanText(common.album, 200),
      genre: cleanText(genreList.join(', '), 120),
      year:
        Number.isInteger(common.year) && common.year > 1000 && common.year < 3000
          ? common.year
          : null,
      duration:
        Number.isFinite(parsed.format?.duration) && parsed.format.duration > 0
          ? parsed.format.duration
          : null,
      bpm:
        Number.isFinite(bpm) && bpm >= 20 && bpm <= 400
          ? Math.round(bpm * 10) / 10
          : null,
      picture,
    };
  } catch {
    // Unreadable tags should not block a structurally valid audio file.
    return {
      title: '',
      artist: '',
      album: '',
      genre: '',
      year: null,
      duration: null,
      bpm: null,
      picture: null,
    };
  }
}

export async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

/** Filename safe to put in a Content-Disposition header and on disk listings. */
export function safeDownloadName(rawName, fallbackExt = 'audio') {
  let name = String(rawName ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '-')
    .trim();
  name = path.basename(name);
  if (!name || name === '.' || name === '..') name = `track.${fallbackExt}`;
  if (name.length > 200) {
    const ext = path.extname(name).slice(0, 10);
    name = name.slice(0, 200 - ext.length) + ext;
  }
  // Truncation can split a surrogate pair. A lone surrogate makes
  // encodeURIComponent() throw when the download header is built.
  return name.toWellFormed();
}

export function contentDisposition(filename, disposition = 'attachment') {
  const safe = safeDownloadName(filename);
  const type = disposition === 'inline' ? 'inline' : 'attachment';
  const ascii = safe
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(safe).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
