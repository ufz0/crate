# Crate

Crate is a small, self-hosted music library built for **downloading**, with a lightweight in-browser preview. There are no accounts, no sign-in and no permission system: anyone can upload a file, preview it, and download it.

## What it does

- A public library with search, sorting, pagination and download counts.
- Download buttons fill orange with a "Saved" confirmation after a download and stay that way until the page is refreshed. "Back to library" returns to the same page, sort, page size and search.
- Every upload is scanned into a compact waveform and audio fingerprint. Strongly similar recordings are listed in a top banner and the `/similar` view.
- Duplicate recordings can be merged from `/similar`, with a confirmation step. The older entry is kept, downloads and metadata are combined, and the duplicate file is removed. "Merge all" only groups non-hidden pairs with a 100% match.
- Matches that are not duplicates can be hidden from `/similar` with a confirmation step. Hiding only suppresses the pair; downloads and files are untouched.
- Multi-file uploads with a live progress row for each file, up to 150 files and 1 GB per file by default.
- Files larger than `UPLOAD_CHUNK_MB` (40 MB by default) are uploaded in chunks, keeping requests below Cloudflare/proxy body limits.
- Build DJ sets from library tracks. Sets persist, can be renamed or deleted, and are always shown by BPM with stable add-order ties. Set downloads are streamed as uncompressed ZIPs with numbered, sanitized, space-free `01-092BPM-Artist-Title.ext` files.
- Shift-click selection to download selected tracks together as a ZIP, or download the whole library from the top of the page.
- Public uploads for MP3, FLAC, WAV, OGG, Opus, M4A, AAC, AIFF and WMA files.
- Reads title, artist, album, genre, year, duration and embedded cover art from tags.
- Reads embedded BPM tags first; when missing, analyzes the audio in the background and normalizes half/double-time results to 70–180 BPM. Manual BPM overrides always win.
- Optional display name per upload for attribution. It creates no account and is shown as "Anonymous" when empty.
- A custom Spotify-style preview player with play/pause, seek, volume, mute and ±10-second controls, backed by HTTP byte-range streaming.
- Upload times are sent as Unix timestamps and rendered in the visitor's local timezone.
- Serves the **original file as an attachment** with the correct name and MIME type when downloaded.
- Light and dark themes, keyboard-friendly UI, mobile navigation.
- SQLite database plus flat-file storage in one data directory.

There is no login, registration, user table, session, password, role, admin area or approval step. Uploads, set edits, BPM overrides, merges and hides are protected by a CSRF token.

### Uploading and selecting multiple files

The upload form accepts several files at once (150 by default). You can build the selection over multiple file-picker visits or drag-and-drop operations; each chosen file is added to the list instead of replacing the previous one. Remove individual files or clear the whole selection before starting. The list stays in place during upload: each row becomes a progress row and then reports success, duplicate or error status with a link to the track. Tag overrides are only applied to single-file uploads; batch uploads use each file's embedded tags.

In the library, hold Shift while clicking a track row to select it. A download bar appears above the list and bundles the selection into `crate-selection.zip`.

### No general delete button

Because there are no accounts, there is no owner who could safely delete an arbitrary file. Crate therefore has no standalone track-delete endpoint. The `/similar` view can merge duplicate recordings; merging keeps the older entry and permanently removes the duplicate file. Hiding a match only suppresses it from Similar and never deletes anything. DJ sets can be deleted without touching the library files. To remove any other track, delete it from the `data/` directory (or use the SQLite database directly). Files that are uploaded are public to stream and download.

## Run it with Docker

Requirements: Docker with Compose v2, and `curl` for the health wait.

```sh
./setup.sh
```

The setup script works from any current directory and:

1. checks Docker, Compose and `curl`,
2. exports the host UID/GID, bind address and port,
3. detects the host timezone,
4. creates `./data`,
5. removes any existing container,
6. copies an existing `crate_crate-data` volume into `./data` when `./data` is empty,
7. rebuilds the image **without Docker's layer cache**,
8. force-recreates the container and waits up to 60 seconds for the health endpoint,
9. prints the URL, data paths, and the log and stop commands.

Open <http://localhost:3000> and start adding music. The health endpoint is `/healthz`.

Running Compose directly works too. Create the data directory first so the container can write to it, and pass the server timezone explicitly:

```sh
mkdir -p data
TZ=Europe/Vienna docker compose up -d
```

Another host port, or local-only access:

```sh
CRATE_PORT=4310 ./setup.sh
CRATE_BIND=127.0.0.1 ./setup.sh
```

Useful commands:

```sh
docker compose logs -f crate     # follow logs
docker compose ps                # health and port status
docker compose down              # stop, keep data
docker inspect --format '{{.State.Health.Status}}' crate
```

Music files, cover art and the database live in `./data` in the repository, bind-mounted to `/data`. The directory is created by `setup.sh` and is not tracked by git; its contents survive every rebuild. Stop the container first so the SQLite database and its WAL files are consistent, then back up:

```sh
docker compose down
tar czf crate-backup.tar.gz -C data .
docker compose up -d
```

Deployments that used the old named volume `crate_crate-data` migrate automatically: when `./data` is still empty, `setup.sh` copies the volume into it before the container starts and fixes ownership to `CRATE_UID`/`CRATE_GID`. The volume is mounted read-only and is never modified or removed. The manual equivalent, run from the repository root with the stack stopped, is:

```sh
mkdir -p data
docker run --rm \
  -v crate_crate-data:/old:ro \
  -v "$PWD/data:/new" \
  -e TARGET_UID="$(id -u)" -e TARGET_GID="$(id -g)" \
  alpine:3 sh -c 'cp -a /old/. /new/ && chown -R "$TARGET_UID:$TARGET_GID" /new'
```

`setup.sh` runs the container as the host user (`CRATE_UID`/`CRATE_GID`) so bind-mounted files stay editable; a direct `docker compose up` falls back to UID/GID 1000. The root filesystem is read-only, and only `/data` and a small `/tmp` tmpfs are writable. Logs are rotated at 10 MB across three files.

**Exposure:** the port is published on `0.0.0.0` by default and Crate has no authentication, so any machine that can reach it can read and upload music. Use `CRATE_BIND=127.0.0.1` for a local-only instance, or put it behind HTTPS and set `COOKIE_SECURE=1`.


## Configuration

All settings are optional environment variables. Put them in a `.env` file next to `docker-compose.yml` or export them before running `./setup.sh` or `docker compose up`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRATE_BIND` | `0.0.0.0` | Host address Compose publishes on. Use `127.0.0.1` for local-only access. |
| `CRATE_PORT` | `3000` | Host port published by Compose. |
| `CRATE_UID` / `CRATE_GID` | host user, `1000` fallback | User the container runs as, so bind-mounted files stay editable. |
| `MAX_UPLOAD_MB` | `1024` | Maximum size of one uploaded file, in MB (1 GB by default). |
| `MAX_FILES_PER_UPLOAD` | `150` | Maximum number of files in one upload selection. |
| `UPLOAD_CHUNK_MB` | `40` | Files above this size are sent in chunks via `/upload/init`, `/upload/chunk` and `/upload/complete`. Keep this below any proxy/Cloudflare request limit. |
| `PAGE_SIZE` | `10` | Default tracks per library page; the library selector can change this per view. |
| `TZ` | host timezone via `setup.sh`, otherwise `UTC` | Fallback timezone for server-rendered dates. Track times are localized in the visitor's browser. |
| `COOKIE_SECURE` | `0` | Set to `1` when the site is served over HTTPS so the CSRF cookie gets the `Secure` flag. |

If you expose Crate to the internet, put it behind HTTPS (Caddy, nginx, Traefik) and set `COOKIE_SECURE=1`.

### Large uploads behind a reverse proxy

Files above `UPLOAD_CHUNK_MB` are uploaded as separate chunk requests, so keep the chunk size under your proxy/Cloudflare request-body limit. The default is 40 MB, safely below Cloudflare's typical 100 MB cap.

Smaller files still upload directly, so the proxy must allow at least `UPLOAD_CHUNK_MB`. Nginx defaults to a **1 MB** request body; raise it:

```nginx
client_max_body_size 1200m;
proxy_request_buffering off;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

Set `UPLOAD_CHUNK_MB` to a value below any stricter proxy limit. Cloudflare plans also impose request-body limits (often 100 MB) before traffic reaches Crate; chunking keeps individual requests below that.

The upload UI retries transient network failures and 5xx responses up to three times. HTTP 413 is not retried because it is a limit, not a transient error.

## Local development

Node.js 22 or newer is required (the container uses Node 24). BPM and fingerprint analysis also need `ffmpeg` on the host PATH; the Docker image includes it.

```sh
npm install
npm start
```

The app uses `./data` by default. To keep development data somewhere else:

```sh
DATA_DIR=/tmp/crate-dev PORT=3000 npm start
```

Run the integration suite (spins up the real HTTP app against a temporary data directory):

```sh
npm test
```

The tests cover anonymous upload, multi-file uploads, chunked uploads, per-file JSON results, CSRF, upload validation, metadata and cover extraction, embedded/analyzed/normalized BPM, manual overrides, background BPM detection, set building, add-all, sorting, set ZIP naming and download integrity, waveform/fingerprint similarity, single and bulk merge confirmation, 100%-only merge-all, hidden matches, preview byte-range streaming, ZIP batch downloads, search, pagination, preserved library state, download feedback markup, duplicate detection, escaping and filename safety, the absence of account routes/tables, and database migrations.

## Routes

| Route | Description |
| --- | --- |
| `GET /` | Library with search, sort and pagination. |
| `GET /sets` | Create and browse DJ sets. |
| `GET /sets/:id` | Build a set, search the library, edit BPM and download it. |
| `GET /sets/:id/download` | Stream the set as `<set-name>.zip`, ordered by BPM. |
| `POST /sets`, `/sets/:id/rename`, `/sets/:id/delete` | Create, rename or delete a set. |
| `POST /sets/:id/tracks`, `/sets/:id/tracks/all`, `/sets/:id/remove` | Add one track, add every library song, or remove a track. |
| `POST /sets/:id/bpm`, `/tracks/:id/bpm` | Set or clear a manual BPM override. |
| `GET /sets/:id/status`, `/tracks/:id/bpm-status` | Poll whether background BPM detection is still running. |
| `GET /similar` | Tracks whose audio fingerprints are strongly similar, with merge actions. |
| `POST /similar/merge` | Merge one confirmed pair; keeps the older track. |
| `POST /similar/merge-all` | Merge all connected pairs with a 100% match. |
| `POST /similar/ignore` | Hide one confirmed pair from Similar without changing files. |
| `GET /tracks/:id` | Track details, preview player and download button. |
| `GET /tracks/:id/stream` | Inline audio preview with HTTP byte-range support. |
| `GET /tracks/:id/download` | Original file as `Content-Disposition: attachment`. |
| `GET /tracks/bulk-download?ids=1,2` | Selected tracks as a ZIP archive (up to 200 per request). |
| `GET /tracks/download-all` | Every available track as `crate-library.zip`. |
| `GET /tracks/:id/cover` | Embedded cover art, if present. |
| `GET /upload`, `POST /upload` | Add one or more audio files. No account needed. |
| `POST /upload/init`, `/upload/chunk`, `/upload/complete` | Internal chunked-upload flow for large files. |
| `GET /healthz` | Container health check. |

`GET /login`, `GET /register`, `GET /account` and `POST /logout` do not exist.

## How it is built

- **Express 5** with server-rendered **EJS** pages; no client framework.
- **better-sqlite3** in WAL mode for track metadata and DJ sets.
- **multer** writes uploads to a temporary directory, then the server validates the file signature, extracts tags with **music-metadata**, hashes the bytes for deduplication and moves the file into place. Batch uploads are processed one file at a time. Large files use `/upload/init` → `/upload/chunk` → `/upload/complete`, with an idempotent completion marker for safe retries.
- **ffmpeg** decodes a bounded audio sample and **music-tempo** analyzes the beat grid only when a file has no embedded BPM tag. Results are cached in SQLite and normalized to 70–180 BPM; manual overrides are stored separately and always win.
- The same decode feeds a compact waveform and spectral fingerprint (`src/fingerprint.js`). Fingerprints are compared against existing tracks to maintain the `track_similarities` pairs behind the banner and `/similar` view; comparison uses the first 60 seconds and tolerates encoding, bitrate and volume changes.
- **archiver** streams selected tracks and BPM-ordered sets as uncompressed ZIPs. Set entries are sanitized and numbered for cross-platform file managers and DJ software.
- CSRF double-submit tokens on the upload form, HttpOnly + SameSite cookie, a strict Content-Security-Policy, `nosniff` and no inline scripts or styles.
- Uploaded files are never executed; previews are streamed inline as audio MIME types with `X-Content-Type-Options: nosniff`, while downloads are forced through `Content-Disposition: attachment`.

### Data layout

In Docker the data directory is `./data` in the repository, mounted at `/data`:

```
data/                (mounted as /data)
├── crate.db          SQLite database (WAL files alongside it)
├── uploads/          original audio files with random names
├── covers/           extracted cover art
└── tmp/
    ├── chunks/       in-progress chunked uploads
    └── completed/    short-lived retry markers
```

Deleting the data directory removes every file. Identical files are detected by SHA-256 and link back to the existing track instead of being stored twice.

### Upgrading from the account-based version

Crate v2 migrates an existing v1 database automatically on startup:

- tracks are preserved, including IDs, download counts and stored files;
- the old username becomes the track's display name (`uploader_name`);
- the `users` and `sessions` tables are dropped.

## Known limitations

- No delete endpoint or moderation UI; remove files from the data directory.
- Embedded BPM is used first. If it is missing, the first 90 seconds are analyzed in the background; files under 10 seconds or undecodable files show `—` unless a manual BPM is set. Half/double-time detections are normalized to 70–180 BPM.
- Similarity uses the first 60 seconds and flags strongly similar recordings, not covers or remixes. Files under ~0.8 seconds are not fingerprinted. Full pair rebuilding is O(n²), but only runs after a backfill of old tracks; uploads update pairs incrementally.
- Merging is permanent and has no undo: the duplicate row, its audio file and any untransferred cover are deleted. "Merge all" only touches pairs at 100% similarity; single merges can be applied to any pair shown on `/similar`.
- Hiding a pair is also permanent: it is stored in `ignored_similarities` and has no restore UI. The tracks, downloads and files are not changed.
- Every file is public to stream and download; do not use this for private material.
- Preview support depends on the browser's audio codecs. MP3 and WAV are widely supported; FLAC, OGG, M4A and WMA vary.
- Upload size and disk space are bounded only by configuration and the host.
- Files are served from local disk, so run a single app instance against one data directory.
