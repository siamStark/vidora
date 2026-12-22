"""Vidora download backend.

FastAPI + yt-dlp + ffmpeg. The Next.js frontend (deployable to Vercel free)
calls this service for info extraction and for preparing merged downloads
(including 2K/4K, which need server-side video+audio merging).

Only download content you own or have permission/license to download.
Private, login-only and DRM-protected content is not supported.
"""

from __future__ import annotations

import ipaddress
import os
import re
import shutil
import socket
import tempfile
import unicodedata
from pathlib import Path
from typing import Optional
from urllib.parse import quote, urlparse

import yt_dlp
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

APP_NAME = "Vidora Backend"

# --- Configuration (environment) -------------------------------------------
CORS_ORIGINS = [
    o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()
] or ["*"]
MAX_PLAYLIST_ITEMS = int(os.getenv("MAX_PLAYLIST_ITEMS", "200"))
MAX_DURATION_SECONDS = int(os.getenv("MAX_DURATION_SECONDS", str(6 * 60 * 60)))
MAX_DOWNLOAD_MB = int(os.getenv("MAX_DOWNLOAD_MB", "8192"))  # 8 GiB guardrail
DOWNLOAD_DIR = Path(os.getenv("DOWNLOAD_DIR", tempfile.gettempdir())) / "vidora-downloads"
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_QUALITIES = {"best", "2160", "1440", "1080", "720", "480", "360", "mp3"}

app = FastAPI(title=APP_NAME, version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Content-Length"],
)


class InfoRequest(BaseModel):
    url: str


# --- Helpers ----------------------------------------------------------------

def validate_url(raw: str) -> str:
    """Basic SSRF protection: only public http(s) URLs are allowed."""
    url = (raw or "").strip()
    if not url or len(url) > 4096:
        raise HTTPException(status_code=400, detail="Please provide a valid URL.")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Only http(s) URLs are allowed.")
    host = parsed.hostname.lower()
    if host in ("localhost",) or host.endswith((".local", ".internal", ".lan")):
        raise HTTPException(status_code=400, detail="Local/internal URLs are not allowed.")

    # Block literal private/reserved IPs, and hostnames resolving to them.
    try:
        literal_ip = ipaddress.ip_address(host)
        ips = [literal_ip]
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None)
        except socket.gaierror:
            raise HTTPException(status_code=400, detail="Could not resolve that host.")
        ips = []
        for info in infos:
            try:
                ips.append(ipaddress.ip_address(info[4][0]))
            except ValueError:
                continue
    # Explicitly block internal ranges. (Not ip.is_private: that also flags
    # the 198.18.0.0/15 benchmarking range, which some DNS/proxy setups use
    # as fake IPs for perfectly public sites like YouTube.)
    blocked_networks = [
        ipaddress.ip_network(net)
        for net in (
            "0.0.0.0/8",
            "10.0.0.0/8",
            "100.64.0.0/10",
            "127.0.0.0/8",
            "169.254.0.0/16",
            "172.16.0.0/12",
            "192.0.0.0/24",
            "192.0.2.0/24",
            "192.168.0.0/16",
            "198.51.100.0/24",
            "203.0.113.0/24",
            "224.0.0.0/4",
            "240.0.0.0/4",
            "::1/128",
            "64:ff9b::/96",
            "100::/64",
            "2001:db8::/32",
            "fc00::/7",
            "fe80::/10",
            "ff00::/8",
        )
    ]
    for ip in ips:
        if any(ip.version == net.version and ip in net for net in blocked_networks):
            raise HTTPException(
                status_code=400, detail="URLs pointing to private/internal addresses are not allowed."
            )
    return url


def base_ydl_opts() -> dict:
    opts: dict = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "socket_timeout": 30,
        "retries": 3,
        "fragment_retries": 3,
        "concurrent_fragment_downloads": 4,
    }
    # Modern yt-dlp needs a JS runtime for some YouTube challenges.
    # Use Node when available; degrade gracefully when it is not.
    node = shutil.which("node") or shutil.which("nodejs")
    if node:
        opts["js_runtimes"] = {"node": {"path": node}}
    # Only for local dev behind a TLS-intercepting proxy. Never enable in
    # production: it disables certificate verification for upstream sites.
    if os.getenv("YTDLP_NO_CHECK_CERTIFICATE", "").lower() in ("1", "true", "yes"):
        opts["nocheckcertificate"] = True
    return opts


# YouTube often bot-blocks datacenter IPs (e.g. free cloud hosts) for the
# default web client. Other player clients sometimes still work, so retry
# with them before giving up.
YOUTUBE_CLIENT_SETS = [None, ["android"], ["ios"], ["tv"], ["web_safari"], ["mweb"], ["android_vr"]]


def is_youtube_url(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return "youtube" in host or host.endswith("youtu.be")


def opts_with_client(opts: dict, clients) -> dict:
    if not clients:
        return opts
    merged = dict(opts)
    merged["extractor_args"] = {"youtube": {"player_client": clients}}
    return merged


def extract_info_with_fallback(url: str, opts: dict):
    client_sets = YOUTUBE_CLIENT_SETS if is_youtube_url(url) else [None]
    last_exc = None
    for clients in client_sets:
        try:
            with yt_dlp.YoutubeDL(opts_with_client(opts, clients)) as ydl:
                return ydl.extract_info(url, download=False)
        except Exception as exc:  # noqa: BLE001 - try next client
            last_exc = exc
    raise last_exc


def clean_error(exc: Exception) -> str:
    msg = re.sub(r"\x1b\[[0-9;]*m", "", str(exc)).strip()
    msg = re.sub(r"^ERROR:\s*", "", msg)
    if len(msg) > 500:
        msg = msg[:500] + "…"
    return msg or "Download failed. The link may be private, removed, or blocked by the platform."


def best_thumbnail(info: dict) -> Optional[str]:
    if info.get("thumbnail"):
        return info["thumbnail"]
    thumbs = info.get("thumbnails") or []
    for thumb in reversed(thumbs):
        if isinstance(thumb, dict) and thumb.get("url"):
            return thumb["url"]
    return None


def entry_url(entry: dict) -> Optional[str]:
    url = entry.get("webpage_url") or entry.get("url") or entry.get("original_url")
    if url and str(url).startswith("http"):
        return str(url)
    video_id = entry.get("id")
    extractor = (entry.get("ie_key") or entry.get("extractor") or "").lower()
    if video_id and "youtube" in extractor:
        return f"https://www.youtube.com/watch?v={video_id}"
    if video_id and re.fullmatch(r"[\w-]{11}", str(video_id)):
        return f"https://www.youtube.com/watch?v={video_id}"
    return str(url) if url else None


def safe_filename(name: str, fallback: str = "video") -> str:
    name = unicodedata.normalize("NFKC", name or fallback)
    name = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    return (name[:180].strip() or fallback)


# --- Routes -----------------------------------------------------------------

@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "service": APP_NAME,
        "yt_dlp": yt_dlp.version.__version__,
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "node": bool(shutil.which("node") or shutil.which("nodejs")),
        "max_playlist_items": MAX_PLAYLIST_ITEMS,
        "max_download_mb": MAX_DOWNLOAD_MB,
    }


@app.post("/api/info")
def info(req: InfoRequest) -> dict:
    url = validate_url(req.url)
    opts = {
        **base_ydl_opts(),
        "extract_flat": "in_playlist",
        "noplaylist": False,
        "playlistend": MAX_PLAYLIST_ITEMS,
        "skip_download": True,
    }
    try:
        data = extract_info_with_fallback(url, opts)
    except yt_dlp.utils.DownloadError as exc:
        raise HTTPException(status_code=400, detail=clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - return a clean client error
        raise HTTPException(status_code=502, detail=clean_error(exc)) from exc

    if not data:
        raise HTTPException(status_code=404, detail="No video information found for that link.")

    entries = data.get("entries")
    if data.get("_type") == "playlist" or entries is not None:
        items = []
        for entry in (entries or [])[:MAX_PLAYLIST_ITEMS]:
            if not entry:
                continue
            e_url = entry_url(entry)
            if not e_url:
                continue
            items.append(
                {
                    "id": entry.get("id"),
                    "title": entry.get("title") or "Untitled video",
                    "url": e_url,
                    "thumbnail": best_thumbnail(entry),
                    "duration": entry.get("duration"),
                }
            )
        if not items:
            raise HTTPException(
                status_code=404,
                detail="Playlist found, but no downloadable items were listed. It may be private or empty.",
            )
        return {
            "type": "playlist",
            "title": data.get("title") or "Playlist",
            "thumbnail": best_thumbnail(data) or items[0].get("thumbnail"),
            "uploader": data.get("uploader") or data.get("channel"),
            "extractor": data.get("extractor_key") or data.get("extractor"),
            "webpage_url": data.get("webpage_url") or url,
            "count": len(items),
            "entries": items,
        }

    duration = data.get("duration")
    if duration and duration > MAX_DURATION_SECONDS:
        raise HTTPException(
            status_code=400,
            detail=f"Video is longer than the {MAX_DURATION_SECONDS // 3600}h limit on this server.",
        )

    heights = sorted(
        {
            int(f["height"])
            for f in (data.get("formats") or [])
            if isinstance(f, dict) and f.get("height") and f.get("vcodec") not in (None, "none")
        },
        reverse=True,
    )
    return {
        "type": "video",
        "id": data.get("id"),
        "title": data.get("title") or "Untitled video",
        "thumbnail": best_thumbnail(data),
        "duration": duration,
        "uploader": data.get("uploader") or data.get("channel"),
        "extractor": data.get("extractor_key") or data.get("extractor"),
        "webpage_url": data.get("webpage_url") or url,
        "qualities": heights,
    }


@app.get("/api/download")
def download(
    url: str = Query(...),
    quality: str = Query("1080"),
    format: str = Query("mp4"),  # noqa: A002 - public API parameter name
):
    url = validate_url(url)
    quality = quality.strip().lower()
    fmt = format.strip().lower()
    if quality not in ALLOWED_QUALITIES:
        raise HTTPException(
            status_code=400,
            detail=f"quality must be one of: {', '.join(sorted(ALLOWED_QUALITIES))}",
        )
    if fmt not in ("mp4", "mp3"):
        raise HTTPException(status_code=400, detail="format must be mp4 or mp3.")
    if quality == "mp3":
        fmt = "mp3"

    # A bare playlist URL would download everything into one request.
    # Playlist downloads are per-item (frontend queue), by design.
    parsed = urlparse(url)
    if "youtube" in (parsed.hostname or "") and parsed.path.rstrip("/") == "/playlist":
        raise HTTPException(
            status_code=400,
            detail="This is a playlist URL. Fetch its info first, then download items one by one.",
        )

    workdir = Path(tempfile.mkdtemp(prefix="job-", dir=str(DOWNLOAD_DIR)))

    def cleanup() -> None:
        shutil.rmtree(workdir, ignore_errors=True)

    if fmt == "mp3":
        format_selector = "bestaudio/best"
        postprocessors = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            }
        ]
    elif quality == "best":
        format_selector = "bestvideo+bestaudio/best"
        postprocessors = []
    else:
        height = int(quality)
        format_selector = (
            f"bestvideo[height<={height}]+bestaudio/"
            f"best[height<={height}]/best"
        )
        postprocessors = []

    opts = {
        **base_ydl_opts(),
        "format": format_selector,
        "outtmpl": str(workdir / "%(title).180B [%(id)s].%(ext)s"),
        "merge_output_format": "mp4" if fmt == "mp4" else None,
        "postprocessors": postprocessors,
        "noplaylist": True,
        # Note: do not set max_downloads=1 here — yt-dlp counts the separate
        # video and audio streams, so merging would abort after success.
        "max_filesize": MAX_DOWNLOAD_MB * 1024 * 1024,
        "overwrites": True,
        "windowsfilenames": True,
    }
    opts = {k: v for k, v in opts.items() if v is not None}

    client_sets = YOUTUBE_CLIENT_SETS if is_youtube_url(url) else [None]
    last_exc = None
    downloaded = False
    for clients in client_sets:
        try:
            with yt_dlp.YoutubeDL(opts_with_client(opts, clients)) as ydl:
                # Check duration/type first so one request = one video.
                meta = ydl.extract_info(url, download=False)
                if meta and meta.get("_type") == "playlist":
                    raise HTTPException(
                        status_code=400,
                        detail="This is a playlist. Download its items one by one.",
                    )
                duration = (meta or {}).get("duration")
                if duration and duration > MAX_DURATION_SECONDS:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Video is longer than the {MAX_DURATION_SECONDS // 3600}h limit on this server.",
                    )
                ydl.download([url])
            downloaded = True
            break
        except HTTPException:
            cleanup()
            raise
        except Exception as exc:  # noqa: BLE001 - try next client
            last_exc = exc
            for leftover in workdir.iterdir():
                if leftover.is_file():
                    leftover.unlink(missing_ok=True)
    try:
        if not downloaded:
            raise last_exc
    except HTTPException:
        cleanup()
        raise
    except yt_dlp.utils.DownloadError as exc:
        cleanup()
        raise HTTPException(status_code=400, detail=clean_error(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        cleanup()
        raise HTTPException(status_code=502, detail=clean_error(exc)) from exc

    files = [
        p
        for p in workdir.iterdir()
        if p.is_file() and not p.name.endswith((".part", ".ytdl", ".temp"))
    ]
    if not files:
        cleanup()
        raise HTTPException(
            status_code=502,
            detail="Download finished but no file was produced. The format may be unavailable.",
        )
    # Prefer the expected extension, then the largest file.
    files.sort(key=lambda p: (p.suffix.lower() == f".{fmt}", p.stat().st_size), reverse=True)
    file_path = files[0]
    if file_path.stat().st_size == 0:
        cleanup()
        raise HTTPException(status_code=502, detail="Downloaded file is empty.")

    download_name = f"{safe_filename(file_path.stem)}.{fmt}"
    media_type = "audio/mpeg" if fmt == "mp3" else "video/mp4"
    return FileResponse(
        path=str(file_path),
        media_type=media_type,
        filename=download_name,
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{quote(download_name)}\"; "
                f"filename*=UTF-8''{quote(download_name)}"
            )
        },
        background=BackgroundTask(cleanup),
    )


@app.get("/")
def root() -> dict:
    return {
        "service": APP_NAME,
        "health": "/health",
        "info": "POST /api/info {\"url\": \"...\"}",
        "download": "GET /api/download?url=...&quality=1080&format=mp4",
    }
