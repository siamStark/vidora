# --- PO-token provider build stage -------------------------------------------
# YouTube bot-blocks many datacenter IPs. The bgutil PO-token provider mints
# proof-of-origin tokens so yt-dlp requests look legitimate. It runs as a
# small Node.js HTTP server on localhost:4416 inside this same container.
FROM node:22-bookworm-slim AS pot-build

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git python3 make g++ ca-certificates \
        libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*

# Keep this tag in sync with bgutil-ytdlp-pot-provider in requirements.txt.
RUN git clone --single-branch --branch 2.0.2 --depth 1 \
        https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /bgutil \
    && cd /bgutil/server \
    && npm ci --no-audit --no-fund \
    && npx tsc \
    && npm prune --omit=dev

# --- Backend ------------------------------------------------------------------
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000

# ffmpeg merges separate video+audio streams (required for 2K/4K).
# The cairo/pango/jpeg/gif/rsvg libraries are runtime deps of the PO-token
# provider's canvas module.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg ca-certificates \
        libcairo2 libpango-1.0-0 libpangocairo-1.0-0 \
        libjpeg62-turbo libgif7 librsvg2-2 \
    && rm -rf /var/lib/apt/lists/*

# Node.js 22 (yt-dlp JS runtime + PO-token provider server).
COPY --from=pot-build /usr/local/bin/node /usr/local/bin/node
COPY --from=pot-build /bgutil/server/build /opt/bgutil/build
COPY --from=pot-build /bgutil/server/node_modules /opt/bgutil/node_modules
COPY --from=pot-build /bgutil/server/package.json /opt/bgutil/package.json

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py .

RUN useradd --create-home appuser && mkdir -p /tmp/vidora-downloads && chown -R appuser:appuser /app /tmp/vidora-downloads
USER appuser

EXPOSE 8000
# Start the PO-token provider on localhost, then the API server.
CMD ["sh", "-c", "node /opt/bgutil/build/main.js --port 4416 & exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
