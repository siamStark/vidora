# Vidora — Video & YouTube Playlist Downloader

A modern video downloader website:

- Paste a **single video** link (YouTube and other yt-dlp-supported social sites) or a **YouTube playlist** link.
- Choose quality: **Best, 2160p (4K), 1440p (2K), 1080p (Full HD), 720p, 480p, 360p, or MP3 audio**.
- For playlists, see every item, select all/none or individual videos, and download the selected items **one by one** at the chosen quality.
- Frontend is deployable to **Vercel free**. The download engine runs as a separate backend (see the honest note below).

> **Only download videos you own, or that you have permission/a license to download.**
> Respect copyright and each platform's terms of service.

## Architecture — read this first (Vercel free honesty)

```text
Browser ──► Next.js frontend (Vercel free) ──► FastAPI backend (yt-dlp + ffmpeg) ──► video site
                     ▲                                    │
                     └──────────── file download ─────────┘
```

**Vercel free serverless alone cannot reliably do this job.** Downloading and
merging separate video+audio streams (required for most 2K/4K and many 1080p
videos) needs `yt-dlp` + `ffmpeg`, long-running processes, temporary disk
space, and large-file bandwidth. Serverless functions have strict time,
memory, and response-size limits, and playlist jobs are long by nature.

So this project is a monorepo with two parts:

| Part | Folder | Where it runs |
| --- | --- | --- |
| Frontend (Next.js) | project root (`app/`) | **Vercel free** ✅ |
| Download backend (FastAPI + yt-dlp + ffmpeg) | `backend/` | Render / Railway / a small VPS / Docker host |

If no backend URL is configured, the website still loads and clearly shows a
setup notice. It never fakes a download.

## Features

- Single-video info: thumbnail, title, duration, uploader, available quality heights.
- Playlist info: title, item count, per-item thumbnail/title/duration.
- Playlist select all / none / individual checkboxes, sequential download queue with progress and stop button.
- Quality cap selection: asking for 2160p means "best video up to 2160p + best audio, merged to MP4". If the source has no 4K, the highest available quality is used instead.
- MP3 audio extraction (192 kbps).
- Backend guardrails: public-URL validation with basic SSRF protection, max playlist items, max duration, max file size, temp-file cleanup after each download, configurable CORS.
- Mobile-responsive dark UI with some Bengali labels.

### How playlist quality selection works

1. You pick one quality (e.g. 1080p Full HD) and fetch the playlist.
2. The backend returns the playlist items (it does not download anything yet).
3. When you click **Download selected**, the browser starts one backend
   download per selected video, in order, each with your chosen quality.
4. There is **no giant ZIP** by default — one huge zip of a 4K playlist would
   need enormous server disk/bandwidth and would fail all-or-nothing. Per-item
   downloads are more reliable; your browser may ask to "allow multiple
   downloads" from the site.

## Run locally

Prerequisites: Node.js 18.18+, Python 3.10+, and `ffmpeg` installed
(`ffmpeg -version`). Node.js also helps yt-dlp with some YouTube challenges.

### 1) Backend

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

Check it: open <http://localhost:8000/health> — you should see
`{"status":"ok", ...}` with yt-dlp version and ffmpeg status.

### 2) Frontend

From the project root:

```bash
npm install
cp .env.example .env.local
# Edit .env.local: NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
npm run dev
```

Open <http://localhost:3000>, paste a video or playlist link, fetch, choose
quality, download.

You can also skip `.env.local` and paste the backend URL into
**⚙ Backend settings** on the page (saved in your browser's localStorage),
then click **Test connection**.

## Deploy the frontend to Vercel (free)

1. Push this project to a GitHub/GitLab/Bitbucket repo.
2. In Vercel: **Add New → Project**, import the repo.
3. Keep **Root Directory** as the project root (where `package.json` is).
   Framework preset: **Next.js**. Build command and output are auto-detected.
4. Add an environment variable:
   - `NEXT_PUBLIC_BACKEND_URL` = your deployed backend URL, e.g.
     `https://vidora-backend.onrender.com` (no trailing slash).
5. Deploy. Then set the backend's `CORS_ORIGINS` to your Vercel domain
   (e.g. `https://your-site.vercel.app`) and redeploy/restart the backend.

If you deploy the frontend before the backend exists, the site will load and
show the setup notice until you add the backend URL (env var or Settings).

## Deploy the backend

The backend is a Docker app (`backend/Dockerfile` includes Python, ffmpeg and
Node.js). Any host that runs Docker works.

### Option A — Render

A `render.yaml` blueprint is included at the project root.

1. Render dashboard → **New → Blueprint**, connect this repo, or create a
   **Web Service** manually with runtime **Docker**,
   Dockerfile path `./backend/Dockerfile`, Docker context `./backend`.
2. Set env vars: `CORS_ORIGINS=https://your-site.vercel.app`
   (comma-separate multiple origins).
3. Deploy and copy the service URL into Vercel's `NEXT_PUBLIC_BACKEND_URL`.

⚠️ Render **free** services sleep when idle (first request is slow) and have
limited CPU/bandwidth. Small videos usually work; long 2K/4K playlist jobs may
time out. A paid instance or VPS is recommended for public use.

### Option B — Railway

1. Railway → **New Project → Deploy from GitHub repo**.
2. Set the service **Root Directory** to `backend` (Railway will use the
   `Dockerfile` there), or point it at `backend/Dockerfile`.
3. Add env var `CORS_ORIGINS=https://your-site.vercel.app`.
   Railway provides `PORT` automatically; the Dockerfile already uses it.
4. Generate a public domain for the service and use it as
   `NEXT_PUBLIC_BACKEND_URL` on Vercel.

### Option C — VPS / any Docker host (most reliable for 4K)

```bash
cd backend
docker build -t vidora-backend .
docker run -d --name vidora-backend -p 8000:8000 \
  -e CORS_ORIGINS=https://your-site.vercel.app \
  --restart unless-stopped vidora-backend
```

Put it behind HTTPS (Caddy/Nginx + Let's Encrypt, or Cloudflare). Browsers
block an HTTPS Vercel page from calling a plain-HTTP backend (mixed content),
so **the backend URL must be HTTPS in production**.

A small VPS (2 vCPU / 4 GB RAM) is enough to start. 2K/4K merging is CPU- and
bandwidth-heavy, so scale CPU/bandwidth as traffic grows.

## Backend API

| Endpoint | Description |
| --- | --- |
| `GET /health` | Status, yt-dlp version, ffmpeg/node availability, limits |
| `POST /api/info` | Body `{"url": "..."}` → video info or playlist with `entries[]` |
| `GET /api/download?url=...&quality=1080&format=mp4` | Streams the merged file as an attachment |

`quality` is one of `best`, `2160`, `1440`, `1080`, `720`, `480`, `360`,
`mp3`. `format` is `mp4` or `mp3` (`quality=mp3` forces MP3).

Backend environment variables (see `backend/.env.example`):

- `CORS_ORIGINS` — comma-separated allowed frontend origins (`*` for local dev only).
- `MAX_PLAYLIST_ITEMS` — default `200`.
- `MAX_DURATION_SECONDS` — default `21600` (6 hours).
- `MAX_DOWNLOAD_MB` — default `8192` (8 GiB) per file.
- `PORT` — default `8000`.

## Limitations (honest list)

- **Private, login-only, age-gated and DRM-protected videos cannot be
  downloaded** (e.g. Netflix, private Instagram/Facebook posts). This project
  does not bypass DRM or access controls.
- **Platforms block downloader servers sometimes.** YouTube/Facebook/Instagram
  may rate-limit or block a server IP, or require sign-in for some videos.
  Keeping `yt-dlp` updated (`pip install -U "yt-dlp[default]"`) fixes many
  breakages; a different server IP/region sometimes helps.
- **2K/4K only exists if the source uploaded it.** The quality picker is a
  maximum cap, not an upscale. 4K files are very large and slow to merge and
  transfer.
- **No playlist ZIP.** Playlist items download individually through the
  browser queue, by design.
- **Free tiers are for testing.** Vercel free is fine for the frontend.
  Free backend hosts sleep, throttle CPU/bandwidth, and may time out on long
  or 4K downloads.
- **Copyright/terms:** downloading other people's content may violate the
  platform's terms and copyright law depending on your use and country. Use
  this for your own content or content you are licensed/permitted to download.
  If you run this publicly, add Terms/Privacy pages and a takedown contact,
  rate limiting, and abuse controls.

## Project structure

```text
.
├── app/
│   ├── layout.js        # Root layout + metadata
│   ├── page.js          # Downloader UI (single video + playlist queue)
│   └── globals.css      # Dark, responsive styling (plain CSS)
├── backend/
│   ├── main.py          # FastAPI + yt-dlp + ffmpeg download engine
│   ├── requirements.txt
│   ├── Dockerfile       # Python + ffmpeg + Node
│   └── .env.example
├── public/
├── .env.example         # NEXT_PUBLIC_BACKEND_URL
├── next.config.mjs
├── package.json
├── render.yaml          # Optional Render blueprint for the backend
└── README.md
```

## Troubleshooting

- **"Backend is not connected yet"** — set `NEXT_PUBLIC_BACKEND_URL` on
  Vercel (and redeploy) or paste the backend URL in ⚙ Backend settings.
- **"Could not reach the backend"** — backend is down/sleeping, the URL is
  wrong, it's HTTP instead of HTTPS, or `CORS_ORIGINS` doesn't include your
  frontend domain.
- **Download starts after a long wait** — normal for 2K/4K: the backend
  downloads and merges the file before sending it. Keep the tab open.
- **A site suddenly fails** — update yt-dlp on the backend and restart it:
  `pip install -U "yt-dlp[default]"` (or rebuild the Docker image).
