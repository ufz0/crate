#!/usr/bin/env bash
set -euo pipefail

readonly APP_NAME="Crate"
readonly APP_SLUG="crate"
readonly ENV_PREFIX="CRATE"
readonly COMPOSE_FILE="docker-compose.yml"
readonly DEFAULT_PORT="3000"
readonly HEALTH_PATH="/healthz"
# Plain array rather than readonly so the script also works on bash 3.2 (macOS).
DATA_DIRS=(data)

# Always work from the repository root, no matter where the script is called from.
project_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd "$project_dir"

if ! command -v docker >/dev/null 2>&1; then
    printf 'Docker is required but was not found on PATH.\n' >&2
    exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
    printf 'curl is required to wait for the health check.\n' >&2
    exit 1
fi

if docker compose version >/dev/null 2>&1; then
    compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
    compose=(docker-compose)
else
    printf 'Docker Compose is required. Install the Docker Compose plugin or docker-compose.\n' >&2
    exit 1
fi

if ! docker info >/dev/null 2>&1; then
    printf 'Error: the Docker daemon is not running.\n' >&2
    exit 1
fi

# Compose substitutes these values. Defaults keep a direct `docker compose up`
# usable, while this script supplies the host user's IDs for bind-mount ownership.
uid_var="${ENV_PREFIX}_UID"
gid_var="${ENV_PREFIX}_GID"
bind_var="${ENV_PREFIX}_BIND"
port_var="${ENV_PREFIX}_PORT"
export "$uid_var=${!uid_var:-$(id -u)}"
export "$gid_var=${!gid_var:-$(id -g)}"
export "$bind_var=${!bind_var:-0.0.0.0}"
export "$port_var=${!port_var:-$DEFAULT_PORT}"

bind_host=${!bind_var}
app_port=${!port_var}
target_uid=${!uid_var}
target_gid=${!gid_var}

# Use the host's IANA timezone for dates inside the container. An explicitly
# exported TZ takes precedence; otherwise read the host's timezone files.
if [ -z "${TZ:-}" ]; then
    if [ -L /etc/localtime ]; then
        local_time_target=$(readlink /etc/localtime)
        case "$local_time_target" in
            *zoneinfo/*) TZ="${local_time_target#*zoneinfo/}" ;;
        esac
    elif [ -f /etc/timezone ]; then
        TZ=$(tr -d '[:space:]' < /etc/timezone)
    fi
fi

if [ -n "${TZ:-}" ]; then
    export TZ
    printf 'Using server timezone: %s\n' "$TZ"
else
    printf 'No host timezone detected; the container will use UTC.\n'
fi

# Create the persistent directories. They are ignored by git and live in the repo.
mkdir -p "${DATA_DIRS[@]}"

printf 'Removing any existing %s containers ...\n' "$APP_NAME"
"${compose[@]}" -f "$COMPOSE_FILE" down --remove-orphans >/dev/null 2>&1 || true
docker rm -f "$APP_SLUG" >/dev/null 2>&1 || true

# Older deployments kept their music in the named crate_crate-data volume.
# Copy it into ./data once, only while ./data is empty and the container is
# stopped so the SQLite files are quiescent. The volume is mounted read-only
# and is never modified or removed.
if [ -z "$(ls -A data)" ] && docker volume inspect crate_crate-data >/dev/null 2>&1; then
    staging="data.migrating"
    rm -rf "$staging"
    mkdir -p "$staging"
    printf 'Copying the old crate_crate-data volume into ./data ...\n'
    if ! docker run --rm \
        -v crate_crate-data:/old:ro \
        -v "$project_dir/$staging:/new" \
        -e TARGET_UID="$target_uid" \
        -e TARGET_GID="$target_gid" \
        alpine:3 sh -c 'cp -a /old/. /new/ && chown -R "$TARGET_UID:$TARGET_GID" /new'; then
        rm -rf "$staging"
        printf 'Migration failed; ./data was left empty and the volume is unchanged.\n' >&2
        exit 1
    fi
    # Move into place only after a complete copy, so a failed run cannot leave
    # a half-migrated library behind.
    shopt -s dotglob nullglob
    entries=("$staging"/*)
    shopt -u dotglob nullglob
    if [ ${#entries[@]} -gt 0 ]; then
        mv -- "${entries[@]}" data/
    fi
    rmdir "$staging"
    printf 'Copied. The old volume was not changed; remove it once the library looks right.\n'
fi

printf 'Building %s from scratch (no cache) ...\n' "$APP_NAME"
"${compose[@]}" -f "$COMPOSE_FILE" build --pull --no-cache

printf 'Starting %s ...\n' "$APP_NAME"
"${compose[@]}" -f "$COMPOSE_FILE" up -d --force-recreate --remove-orphans

display_host=$bind_host
if [[ $display_host == '0.0.0.0' || $display_host == '::' ]]; then
    display_host=127.0.0.1
fi
url="http://${display_host}:${app_port}"
health_url="${url}${HEALTH_PATH}"

printf 'Waiting for %s ...\n' "$health_url"
for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "$health_url" >/dev/null 2>&1; then
        printf '\n%s is running.\n' "$APP_NAME"
        printf 'URL: %s\n' "$url"
        printf 'Health: %s\n' "$health_url"
        for dir in "${DATA_DIRS[@]}"; do
            printf 'Data: %s\n' "$project_dir/$dir"
        done
        printf 'Logs: %s -f %s logs -f\n' "${compose[*]}" "$COMPOSE_FILE"
        printf 'Stop: %s -f %s down\n' "${compose[*]}" "$COMPOSE_FILE"
        exit 0
    fi
    sleep 1
done

printf 'The container did not become healthy in time.\n' >&2
"${compose[@]}" -f "$COMPOSE_FILE" ps >&2 || true
"${compose[@]}" -f "$COMPOSE_FILE" logs --tail=80 >&2 || true
exit 1
