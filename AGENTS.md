# AGENTS.md

## Project constraints

- Crate is a single-node, account-free music library. Downloads and previews are public; uploads are public.
- Do not add accounts, sessions, roles, admin areas, or a delete endpoint unless explicitly requested.
- Keep visible copy functional and sparse. Filler/marketing text has repeatedly been removed.
- Keep the UI dependency-free: Express 5 + EJS + plain CSS/JS. No frameworks or CDNs.

## Commands

- Node.js 22+ is required. Tests need `ffmpeg` on `PATH`; the Docker runtime includes it.
- `npm install`
- `npm start` (or `npm run dev` for watch mode)
- `npm test` — integration suite against a real HTTP server and temporary data directories.
- Focused test file: `node --test test/app.test.js`
- Single test: `node --test --test-name-pattern="beat analysis" test/app.test.js`
- Manual runs should use a temporary data dir:
  `DATA_DIR=/tmp/crate-dev PORT=3000 npm start`
  (default is `./data`)
- No lint, typecheck, formatter, or CI scripts exist.
- For deployment use `CRATE_PORT=4310 ./setup.sh`. It exports the host UID/GID, builds with `--pull --no-cache`, force-recreates the container, and waits for `/healthz`. State is a bind mount of `./data`, so it survives every rebuild. When `./data` is empty and the old `crate_crate-data` volume exists, it first copies the volume in (mounted read-only, ownership fixed) and never modifies the volume.
- Deployment follows the homelab Docker pattern: project/image/container/service all named `crate`, pinned `node:24-bookworm-slim`, `restart: unless-stopped`, host UID/GID through `CRATE_UID`/`CRATE_GID`, `CRATE_BIND`/`CRATE_PORT`, `/healthz` health check, log rotation, build context without runtime data.
- `docker compose up -d` directly does **not** inherit the host timezone; pass `TZ=Europe/Vienna` or use `setup.sh`.

## Architecture

- Entrypoint: `src/server.js` -> `createApp()` in `src/app.js`.
- All routes live in `src/routes/tracks.js`; UI is EJS under `views/`; browser JS/CSS is under `public/`.
- SQLite via better-sqlite3 in WAL mode. Schema and inline migrations are in `src/db.js`; current `user_version` is 7. Schema changes require updating `CURRENT_VERSION`, `TRACK_COLUMNS`, migration copy lists, and the migration tests — there is no migration CLI.
- Upload pipeline: multer temp file → magic-byte check → music-metadata tags → SHA-256 duplicate check → fingerprint analysis + background BPM detection → move into `DATA_DIR/uploads`.
- `src/fingerprint.js` stores a 96-point waveform and a compact spectral fingerprint; `src/similarity.js` compares fingerprints and maintains `track_similarities` (pairs at or above 0.85). Uploads update pairs incrementally. On startup, only tracks with `NULL` `fingerprint_source` are analyzed, and a full pair recompute runs only after such a backfill.
- `fingerprint_source` records `analyzed` or `none`. Files under ~0.8 seconds or undecodable files get no fingerprint. `/similar` shows the pairs; a banner at the top of every other page links to it.
- `ignored_similarities` remembers pairs hidden with `POST /similar/ignore`; the Similar list, banner count and merge-all plan all filter them out. Ignoring never touches files and survives pair recomputes and merges (hidden pairs transfer to the kept track).
- `/similar` is the only flow that deletes track files: `POST /similar/merge` and `POST /similar/merge-all` require both CSRF and `confirm=yes`. Merging keeps the lower-id (older) track, sums downloads, fills missing metadata, transfers manual BPM, set membership, similarity and ignored pairs, then deletes the duplicate row and its audio/cover files. Merge-all uses connected components of non-ignored pairs with `score >= 0.999` only. There is still no general delete endpoint.
- Files above `UPLOAD_CHUNK_MB` use `/upload/init` → `/upload/chunk` → `/upload/complete`. Chunks write under `tmp/chunks/<uuid>/`; completion markers under `tmp/completed/` make retries idempotent. Do not bypass the manifest size/chunk-size validation.
- `bpm_source` records `tag`, `analyzed`, `none`, or `NULL` while detection is pending. Embedded BPM is preferred; only missing tags trigger `music-tempo` analysis in the background (`src/bpm.js`). Results are normalized to 70–180 BPM. Files under 10 seconds or undecodable files become `none`. `manual_bpm` always wins and is edited via `POST /tracks/:id/bpm` or `/sets/:id/bpm`. `FFMPEG_PATH` overrides the ffmpeg binary.
- `sets` and `set_tracks` hold DJ sets. `set_tracks.position` preserves add order for BPM ties. `POST /sets/:id/tracks/all` idempotently appends every missing library track in library order. `/sets/:id` sorts by `COALESCE(manual_bpm, bpm)` with unknown BPM last; `/sets/:id/download` streams an uncompressed ZIP through `src/sets.js`, which sanitizes the folder and `NN-BBBBPM-Artist-Title.ext` names with all whitespace removed. Set deletion removes only the set, never tracks or files.
- Storage layout: `DATA_DIR/{crate.db, uploads/, covers/, tmp/}`. In Docker `DATA_DIR=/data` is a bind mount of `./data` in the repository; `setup.sh` creates it and it is not tracked by git.
- `/tracks/:id/stream` supports HTTP byte ranges (206). `/tracks/:id/download` is an attachment and disables ranges. `/tracks/bulk-download`, `/tracks/download-all` and `/sets/:id/download` stream uncompressed ZIPs. Keep the bulk routes registered before `/tracks/:id` so the dynamic route does not swallow them. The bulk route is capped at 200 IDs; download-all streams every available file.
- The player is a custom fixed bar on track pages; do not restore native `<audio controls>`.
- Track times are sent as Unix seconds and formatted in the browser's locale/timezone. Do not server-format the displayed upload time.

## Non-obvious gotchas

- CSRF is double-submit. In both the EJS form and JS `FormData`, `_csrf` must be appended **before** the audio file/chunk; multer's fileFilter checks it before writing.
- Dynamic HTML is `Cache-Control: no-store`; CSS/JS are cache-busted with `?v=<assetVersion>`. Link new assets with the version query or browsers may keep stale files. CSP forbids inline JS/CSS.
- Upload UI is progressive enhancement: JS uploads one file per request (or one chunk per request for large files) with `Accept: application/json`; a no-JS form posts all files directly and gets HTML back. Chunking only happens with JS. Keep both paths working.
- Upload defaults live in `src/config.js`: 150 files, 1024 MB per file, 40 MB chunks. Tests override these to 2 MB / 100 KB chunks / small pages, so do not infer production limits from test config.
- Tests write to OS temp directories and use ephemeral ports; never point them at the real data directory.
- BPM/set tests require ffmpeg and generate click tracks. They cover embedded-tag priority, normalization, background detection, stable BPM ties, manual overrides, ZIP naming and set deletion. The chunked-upload test exercises init/chunk/complete and retry idempotency.
- Batch uploads retry transient network errors and HTTP 408/425/429/5xx up to three times; 413 is not retried. If 413 happens despite Crate's limit, check the reverse proxy (nginx defaults to 1 MB) or a Cloudflare body limit; chunk size must be below that limit. See README.
- `src/server.js` deliberately sets long keep-alive/request timeouts for 1 GB uploads; keep those when changing the HTTP server.
- README is high-level; verify defaults against `src/config.js`, `docker-compose.yml`, and the scripts.

## Git and data safety

- Never delete files under `DATA_DIR` (the bind-mounted `data/`) without explicit permission, and do not remove the legacy `crate_crate-data` volume: older deployments may still hold the only copy of the music.
- Remote: `https://github.com/ufz0/crate.git`.
