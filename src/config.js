import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function intFrom(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function boolFrom(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

/**
 * Build the runtime configuration. Every value can be overridden explicitly
 * (used by the test suite) or through environment variables (used in Docker).
 */
export function loadConfig(overrides = {}) {
  const env = process.env;
  const dataDir = path.resolve(
    overrides.dataDir ?? env.DATA_DIR ?? path.join(projectRoot, 'data'),
  );

  return {
    projectRoot,
    env: overrides.env ?? env.NODE_ENV ?? 'development',
    host: overrides.host ?? env.HOST ?? '0.0.0.0',
    port: intFrom(overrides.port ?? env.PORT, 3000, { max: 65535 }),
    dataDir,
    uploadsDir: path.join(dataDir, 'uploads'),
    coversDir: path.join(dataDir, 'covers'),
    tmpDir: path.join(dataDir, 'tmp'),
    chunksDir: path.join(dataDir, 'tmp', 'chunks'),
    completedDir: path.join(dataDir, 'tmp', 'completed'),
    dbFile: path.join(dataDir, 'crate.db'),
    maxUploadBytes:
      overrides.maxUploadBytes ??
      intFrom(env.MAX_UPLOAD_MB, 1024, { min: 1, max: 8192 }) * 1024 * 1024,
    chunkSizeBytes:
      overrides.chunkSizeBytes ??
      intFrom(env.UPLOAD_CHUNK_MB, 40, { min: 1, max: 95 }) * 1024 * 1024,
    maxFilesPerUpload: intFrom(
      overrides.maxFilesPerUpload ?? env.MAX_FILES_PER_UPLOAD,
      150,
      { min: 1, max: 500 },
    ),
    maxCoverBytes: 8 * 1024 * 1024,
    pageSize: intFrom(overrides.pageSize ?? env.PAGE_SIZE, 10, { min: 1, max: 500 }),
    secureCookies: boolFrom(overrides.secureCookies ?? env.COOKIE_SECURE, false),
  };
}

export function prepareStorage(config) {
  for (const dir of [
    config.dataDir,
    config.uploadsDir,
    config.coversDir,
    config.tmpDir,
    config.chunksDir,
    config.completedDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
