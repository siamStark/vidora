"use client";

import { useEffect, useMemo, useRef, useState } from "react";

const QUALITIES = [
  { value: "best", label: "Best available", hint: "সর্বোচ্চ" },
  { value: "2160", label: "2160p · 4K", hint: "Ultra HD" },
  { value: "1440", label: "1440p · 2K", hint: "QHD" },
  { value: "1080", label: "1080p · Full HD", hint: "FHD" },
  { value: "720", label: "720p · HD", hint: "" },
  { value: "480", label: "480p", hint: "" },
  { value: "360", label: "360p", hint: "ছোট ফাইল" },
  { value: "mp3", label: "MP3 · Audio only", hint: "শুধু অডিও" },
];

const PLATFORMS = [
  "YouTube",
  "YouTube Playlist",
  "Facebook",
  "Instagram",
  "TikTok",
  "X / Twitter",
  "Vimeo",
  "Dailymotion",
  "Reddit",
  "+ yt-dlp supported sites",
];

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return "";
  const s = Math.round(Number(seconds));
  if (!Number.isFinite(s)) return "";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function normalizeBackend(value) {
  return (value || "").trim().replace(/\/+$/, "");
}

export default function Home() {
  const envBackend = normalizeBackend(process.env.NEXT_PUBLIC_BACKEND_URL || "");
  const [url, setUrl] = useState("");
  const [quality, setQuality] = useState("1080");
  const [backendUrl, setBackendUrl] = useState(envBackend);
  const [backendDraft, setBackendDraft] = useState(envBackend);
  const [showSettings, setShowSettings] = useState(false);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [health, setHealth] = useState(null); // null | {ok:boolean, text:string}
  const [error, setError] = useState("");
  const [info, setInfo] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [queue, setQueue] = useState(null); // {done,total,current}
  const queueCancel = useRef(false);

  useEffect(() => {
    try {
      const saved = normalizeBackend(window.localStorage.getItem("backendUrl") || "");
      if (saved) {
        setBackendUrl(saved);
        setBackendDraft(saved);
      } else if (!envBackend) {
        setShowSettings(true);
      }
    } catch {
      // localStorage unavailable; env value still works.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isPlaylist = info?.type === "playlist";
  const entries = useMemo(() => (isPlaylist ? info.entries || [] : []), [info, isPlaylist]);
  const selectedEntries = useMemo(
    () => entries.filter((e) => selected.has(e.url)),
    [entries, selected]
  );

  function saveBackend() {
    const value = normalizeBackend(backendDraft);
    setBackendUrl(value);
    setHealth(null);
    try {
      if (value) window.localStorage.setItem("backendUrl", value);
      else window.localStorage.removeItem("backendUrl");
    } catch {}
    setError("");
  }

  async function checkHealth() {
    const base = normalizeBackend(backendDraft || backendUrl);
    if (!base) {
      setHealth({ ok: false, text: "Backend URL is empty. Paste your backend URL first." });
      return;
    }
    setChecking(true);
    setHealth(null);
    try {
      const res = await fetch(`${base}/health`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      setHealth({
        ok: true,
        text: `Backend connected ✓ yt-dlp ${data.yt_dlp || "?"} · ffmpeg ${data.ffmpeg ? "ready" : "missing"}`,
      });
      saveBackend();
    } catch (e) {
      setHealth({
        ok: false,
        text: `Could not reach backend: ${e.message}. Check the URL and that the backend is running.`,
      });
    } finally {
      setChecking(false);
    }
  }

  async function fetchInfo(e) {
    e?.preventDefault();
    setError("");
    setInfo(null);
    setQueue(null);
    const target = url.trim();
    if (!target) {
      setError("Please paste a video or playlist link first. / আগে একটি লিংক paste করুন।");
      return;
    }
    if (!backendUrl) {
      setShowSettings(true);
      setError(
        "Backend is not connected yet. This frontend can live on Vercel free, but downloads need the backend engine (yt-dlp + ffmpeg). Deploy the backend/ folder and paste its URL in Settings below."
      );
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`${backendUrl}/api/info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `Request failed (HTTP ${res.status})`);
      setInfo(data);
      if (data.type === "playlist") {
        setSelected(new Set((data.entries || []).map((item) => item.url)));
      } else {
        setSelected(new Set());
      }
    } catch (err) {
      setError(
        err.message === "Failed to fetch"
          ? "Could not reach the backend. Is it running, and is the Backend URL correct? (CORS must allow this site.)"
          : err.message
      );
    } finally {
      setLoading(false);
    }
  }

  function downloadUrlFor(targetUrl) {
    const format = quality === "mp3" ? "mp3" : "mp4";
    const params = new URLSearchParams({ url: targetUrl, quality, format });
    return `${backendUrl}/api/download?${params.toString()}`;
  }

  function triggerDownload(targetUrl) {
    const a = document.createElement("a");
    a.href = downloadUrlFor(targetUrl);
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function downloadSelectedPlaylist() {
    if (!selectedEntries.length || queue) return;
    queueCancel.current = false;
    setError("");
    const items = [...selectedEntries];
    setQueue({ done: 0, total: items.length, current: "" });
    for (let i = 0; i < items.length; i++) {
      if (queueCancel.current) break;
      setQueue({ done: i, total: items.length, current: items[i].title || items[i].url });
      triggerDownload(items[i].url);
      // Give the browser time to start each download before the next one.
      // The browser may ask to "allow multiple downloads" — allow it.
      await new Promise((r) => setTimeout(r, 3000));
    }
    setQueue((q) =>
      q ? { done: queueCancel.current ? q.done : items.length, total: items.length, current: "" } : q
    );
    setTimeout(() => setQueue(null), 6000);
  }

  function toggleEntry(entryUrl) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(entryUrl)) next.delete(entryUrl);
      else next.add(entryUrl);
      return next;
    });
  }

  return (
    <main className="page">
      <div className="glow glow-a" aria-hidden="true" />
      <div className="glow glow-b" aria-hidden="true" />

      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">▶</span>
          <span>
            Vid<strong>ora</strong>
          </span>
        </div>
        <button className="ghost-btn" type="button" onClick={() => setShowSettings((v) => !v)}>
          ⚙ Backend settings
        </button>
      </header>

      <section className="hero">
        <p className="eyebrow">ভিডিও ডাউনলোডার · Video &amp; Playlist Downloader</p>
        <h1>
          Paste a link.
          <br />
          Download in <span className="grad">Full HD, 2K or 4K</span>.
        </h1>
        <p className="sub">
          Single video or a full YouTube playlist — choose quality up to 2160p, or MP3 audio.
          Playlist items download one by one, so you can pick only the ones you want.
        </p>

        <div className="platforms" aria-label="Supported platforms">
          {PLATFORMS.map((p) => (
            <span key={p} className="chip">
              {p}
            </span>
          ))}
        </div>

        <form className="card downloader" onSubmit={fetchInfo}>
          <label className="label" htmlFor="url-input">
            Video or playlist link
          </label>
          <div className="url-row">
            <input
              id="url-input"
              type="url"
              inputMode="url"
              placeholder="https://www.youtube.com/watch?v=…  or  playlist?list=…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              autoComplete="off"
              spellCheck="false"
            />
            <button className="primary-btn" type="submit" disabled={loading}>
              {loading ? "Checking…" : "Fetch video"}
            </button>
          </div>

          <span className="label">Quality · কোয়ালিটি</span>
          <div className="quality-grid" role="radiogroup" aria-label="Download quality">
            {QUALITIES.map((q) => (
              <button
                key={q.value}
                type="button"
                role="radio"
                aria-checked={quality === q.value}
                className={`quality-btn ${quality === q.value ? "active" : ""}`}
                onClick={() => setQuality(q.value)}
              >
                <span>{q.label}</span>
                {q.hint ? <small>{q.hint}</small> : null}
              </button>
            ))}
          </div>
          <p className="hint">
            If the video itself has no 2K/4K version, the highest available quality is downloaded
            instead. 2K/4K files are large — the backend merges video + audio before sending.
          </p>

          {!backendUrl && (
            <div className="notice" role="note">
              <strong>Setup needed:</strong> this page can live on <strong>Vercel free</strong>, but
              Vercel alone cannot run the download engine (yt-dlp + ffmpeg) or merge 2K/4K files.
              Deploy the included <code>backend/</code> folder (Render / Railway / VPS) and paste
              its URL in Backend settings. Until then, fetching/downloading will not work — no fake
              downloads here.
            </div>
          )}

          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </form>

        {showSettings && (
          <section className="card settings" aria-label="Backend settings">
            <h2>Backend settings</h2>
            <p>
              Backend API URL (saved in this browser). On Vercel you can also set{" "}
              <code>NEXT_PUBLIC_BACKEND_URL</code> as an environment variable.
            </p>
            <div className="url-row">
              <input
                type="url"
                placeholder="https://your-backend.onrender.com  or  http://localhost:8000"
                value={backendDraft}
                onChange={(e) => setBackendDraft(e.target.value)}
                autoComplete="off"
                spellCheck="false"
              />
              <button className="secondary-btn" type="button" onClick={saveBackend}>
                Save
              </button>
              <button className="secondary-btn" type="button" onClick={checkHealth} disabled={checking}>
                {checking ? "Checking…" : "Test connection"}
              </button>
            </div>
            {backendUrl && (
              <p className="hint">
                Current backend: <code>{backendUrl}</code>
              </p>
            )}
            {health && <p className={health.ok ? "ok-text" : "error-text"}>{health.text}</p>}
          </section>
        )}

        {info && !isPlaylist && (
          <section className="card result" aria-label="Video result">
            {info.thumbnail && (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="thumb" src={info.thumbnail} alt="" />
            )}
            <div className="result-body">
              <h2>{info.title || "Untitled video"}</h2>
              <p className="meta">
                {[info.uploader, formatDuration(info.duration), info.extractor]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {Array.isArray(info.qualities) && info.qualities.length > 0 && (
                <p className="meta">
                  Available heights: {info.qualities.map((h) => `${h}p`).join(", ")}
                </p>
              )}
              <button
                className="primary-btn big"
                type="button"
                onClick={() => triggerDownload(info.webpage_url || url.trim())}
              >
                ⬇ Download {quality === "mp3" ? "MP3" : quality === "best" ? "best quality" : `${quality}p`}
              </button>
              <p className="hint">
                The backend prepares the file first (2K/4K merging can take a while), then your
                browser download starts. Keep this tab open.
              </p>
            </div>
          </section>
        )}

        {info && isPlaylist && (
          <section className="card result playlist" aria-label="Playlist result">
            <div className="playlist-head">
              {info.thumbnail && (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="thumb small" src={info.thumbnail} alt="" />
              )}
              <div>
                <h2>{info.title || "Playlist"}</h2>
                <p className="meta">
                  {entries.length} videos · {selectedEntries.length} selected · quality{" "}
                  {quality === "mp3" ? "MP3" : quality === "best" ? "Best" : `${quality}p`}
                </p>
              </div>
            </div>

            <div className="playlist-actions">
              <button
                className="secondary-btn"
                type="button"
                onClick={() => setSelected(new Set(entries.map((e) => e.url)))}
              >
                Select all
              </button>
              <button className="secondary-btn" type="button" onClick={() => setSelected(new Set())}>
                Select none
              </button>
              <button
                className="primary-btn"
                type="button"
                disabled={!selectedEntries.length || !!queue}
                onClick={downloadSelectedPlaylist}
              >
                ⬇ Download selected ({selectedEntries.length})
              </button>
              {queue && (
                <button
                  className="ghost-btn danger"
                  type="button"
                  onClick={() => {
                    queueCancel.current = true;
                  }}
                >
                  Stop queue
                </button>
              )}
            </div>

            {queue && (
              <div className="queue" role="status">
                <div className="queue-bar">
                  <div
                    className="queue-fill"
                    style={{ width: `${Math.round((queue.done / Math.max(queue.total, 1)) * 100)}%` }}
                  />
                </div>
                <p>
                  Starting download {Math.min(queue.done + 1, queue.total)} of {queue.total}
                  {queue.current ? `: ${queue.current}` : ""}. If your browser asks, allow
                  multiple downloads from this site. Each file is prepared by the backend, so large
                  2K/4K items may take time between downloads.
                </p>
              </div>
            )}

            <ol className="entry-list">
              {entries.map((entry, i) => (
                <li key={entry.url} className="entry">
                  <label className="entry-check">
                    <input
                      type="checkbox"
                      checked={selected.has(entry.url)}
                      onChange={() => toggleEntry(entry.url)}
                    />
                    <span className="entry-index">{i + 1}</span>
                  </label>
                  {entry.thumbnail && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="entry-thumb" src={entry.thumbnail} alt="" loading="lazy" />
                  )}
                  <div className="entry-body">
                    <span className="entry-title">{entry.title || entry.url}</span>
                    <span className="meta">{formatDuration(entry.duration)}</span>
                  </div>
                  <button
                    className="secondary-btn"
                    type="button"
                    onClick={() => triggerDownload(entry.url)}
                  >
                    ⬇
                  </button>
                </li>
              ))}
            </ol>
          </section>
        )}
      </section>

      <section className="features">
        <article className="card feature">
          <h3>🎬 Up to 4K quality</h3>
          <p>
            2160p (4K), 1440p (2K), 1080p Full HD, 720p, 480p, 360p or MP3. Video and audio are
            merged on the backend with ffmpeg.
          </p>
        </article>
        <article className="card feature">
          <h3>📃 Full playlists</h3>
          <p>
            Paste a YouTube playlist, tick the videos you want, and download them one by one at the
            selected quality. No giant zip file that fails halfway.
          </p>
        </article>
        <article className="card feature">
          <h3>📱 Works on phone</h3>
          <p>
            Simple, fast, mobile-friendly page. The heavy work happens on the backend, not on your
            phone.
          </p>
        </article>
      </section>

      <section className="card notes">
        <h2>Good to know · জেনে রাখুন</h2>
        <ul>
          <li>Only download videos you own, or that you have permission/license to download.</li>
          <li>Private, login-only and DRM-protected videos (e.g. Netflix) cannot be downloaded.</li>
          <li>
            Platforms sometimes block downloader servers. If a site stops working, the backend
            usually needs a yt-dlp update.
          </li>
          <li>
            Frontend hosting on Vercel free is fine. The backend needs a host that allows long
            running processes and large files (Render, Railway or a VPS) — see the README.
          </li>
        </ul>
      </section>

      <footer className="footer">
        Vidora · Frontend on Vercel + yt-dlp backend · Respect creators and platform terms.
      </footer>
    </main>
  );
}
