#!/usr/bin/env bash
set -euo pipefail

# Always run Compose from the repository root, no matter where the script is
# called from.
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed or not on PATH." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Error: Docker Compose v2 is required." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "Error: the Docker daemon is not running." >&2
  exit 1
fi

# Remove the existing container and network if this stack is already present.
# The named data volume is intentionally left untouched, so uploaded music
# survives every rebuild. Use "docker compose down -v" to delete the data too.
if [ -n "$(docker compose ps -aq)" ]; then
  echo "Removing the existing Crate container..."
else
  echo "No existing Crate container found."
fi
docker compose down --remove-orphans

# Always rebuild without Docker's layer cache and then force a fresh container.
# This guarantees edits to the app are picked up even when an old image with the
# same tag already exists.
echo "Rebuilding the image without cache..."
docker compose build --no-cache

echo "Starting a fresh Crate container..."
docker compose up -d --force-recreate --remove-orphans

echo
docker compose ps
echo
echo "Crate is running with a freshly rebuilt image. Data was kept in the crate-data volume."
