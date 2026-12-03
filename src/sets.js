import path from 'node:path';
import { SUPPORTED_EXTENSIONS } from './audio.js';

const MAX_PART_LENGTH = 120;
const MAX_FILE_BASE_LENGTH = 180;
const RESERVED_WINDOWS_NAME =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/**
 * One safe path component for ZIP entries. Keeps Unicode letters and spaces,
 * but removes separators, Windows-illegal characters, control characters and
 * leading/trailing dots that can break file managers or extraction tools.
 */
export function sanitizeArchivePart(value, fallback = 'Set') {
  let name = String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();

  if (!name) name = fallback;
  if (RESERVED_WINDOWS_NAME.test(name)) name = `_${name}`;
  if (name.length > MAX_PART_LENGTH) {
    name = name.slice(0, MAX_PART_LENGTH).trimEnd();
  }
  return (name || fallback).toWellFormed();
}

export function setFolderName(name) {
  return sanitizeArchivePart(name, 'Set');
}

export function setZipName(name) {
  return `${setFolderName(name)}.zip`;
}

function trackExtension(...names) {
  for (const name of names) {
    const extension = path.extname(String(name ?? '')).slice(1).toLowerCase();
    if (SUPPORTED_EXTENSIONS.includes(extension)) return extension;
  }
  return 'audio';
}

export function bpmForFileName(bpm) {
  const value = Number(bpm);
  if (!Number.isFinite(value) || value <= 0) return '---';
  return String(Math.round(value)).padStart(3, '0');
}

/**
 * `01-092BPM-Artist-Title.mp3`
 * The index is based on the already BPM-sorted set order. Whitespace is
 * removed from the final file name so DJ software sees compact, portable names.
 */
export function setTrackFileName(index, bpm, artist, title, ...extensionHints) {
  const prefix = String(index).padStart(2, '0');
  const artistPart = sanitizeArchivePart(artist, 'Unknown artist');
  const titlePart = sanitizeArchivePart(title, 'Untitled');
  const extension = trackExtension(...extensionHints);
  const base = `${prefix} - ${bpmForFileName(bpm)} BPM - ${artistPart} - ${titlePart}`;
  const maxBase = MAX_FILE_BASE_LENGTH - extension.length - 1;
  const trimmed = base.length > maxBase ? base.slice(0, maxBase).trimEnd() : base;
  return `${trimmed}.${extension}`.replace(/\s+/g, '').toWellFormed();
}
