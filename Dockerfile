# syntax=docker/dockerfile:1.7

# ---------------------------------------------------------------------------
# Build stage: install production dependencies, compiling better-sqlite3
# only when a prebuilt binary is not available for this platform.
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim AS deps

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

# ---------------------------------------------------------------------------
# Runtime stage: small image, no build toolchain, runs as the node user.
# ffmpeg is included for real BPM analysis of uploaded audio.
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY views ./views
COPY public ./public

RUN mkdir -p /data/uploads /data/covers /data/tmp \
    && chown -R node:node /data

USER node

EXPOSE 3000

# No VOLUME declaration: state is a bind mount from the repository (./data),
# so a plain `docker run` without a mount does not create an anonymous volume.

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"]

CMD ["node", "src/server.js"]
