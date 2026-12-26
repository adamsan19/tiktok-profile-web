#!/usr/bin/env node
/**
 * TikTok Profile Web — server.mjs
 *
 * Zero-dependency Node HTTP server:
 *   - serves the static UI in ./public
 *   - GET /api/profile?username=...            search profile + videos (Chrome headless, cached)
 *   - GET /api/video?username=...&id=...       single video detail (from cache/capture)
 *   - GET /api/download?username=&id=&type=video|cover|json&q=<sourceIndex>&inline=1
 *   - GET /api/image?url=...                   image proxy for tiktokcdn images
 *   - GET /api/health
 *
 * Run:  node server.mjs        (open http://127.0.0.1:8787)
 * Env:  PORT, HOST, CACHE_TTL_MS, CHROME_PORT, CHROME_PATH
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChromeManager, captureProfile, normalizeUsername, UserError, UA } from './lib/tiktok.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 5 * 60 * 1000);
const CHROME_PORT = Number(process.env.CHROME_PORT || 9345);
const VIDEO_CACHE_TTL_MS = 10 * 60 * 1000;

const DOWNLOAD_HEADERS = { 'User-Agent': UA, Referer: 'https://www.tiktok.com/', Accept: '*/*' };
const IMAGE_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.tiktok.com/',
  Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
};
const IMAGE_HOST_SUFFIXES = [
  '.tiktokcdn.com', '.tiktokcdn-us.com', '.tiktokcdn-eu.com',
  '.tiktokv.com', '.ibytedtos.com', '.byteicdn.com', '.muscdn.com',
];

const chrome = new ChromeManager({ port: CHROME_PORT });

// ------------------------------------------------------------------ profile cache + queue
const profileCache = new Map(); // key -> { data, at }
const inflight = new Map();     // key -> Promise
let captureChain = Promise.resolve();

function enqueue(task) {
  const run = captureChain.then(task, task);
  captureChain = run.catch(() => {});
  return run;
}

async function getProfile(rawUsername, { force = false } = {}) {
  const uname = normalizeUsername(rawUsername);
  const key = uname.toLowerCase();
  const hit = profileCache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) return { data: hit.data, cached: true };

  let p = inflight.get(key);
  if (!p) {
    p = enqueue(async () => {
      const data = await captureProfile(chrome, uname, { scrollRounds: 2 });
      profileCache.set(key, { data, at: Date.now() });
      return data;
    }).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  const data = await p;
  return { data, cached: false };
}

// ------------------------------------------------------------------ helpers
function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function safeName(s) {
  return String(s || '').replace(/[^A-Za-z0-9._-]/g, '') || 'tiktok';
}

function hostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase();
  return IMAGE_HOST_SUFFIXES.some((suffix) => h.endsWith(suffix));
}

async function fetchFirst(urls, { headers = DOWNLOAD_HEADERS, minBytes = 2000 } = {}) {
  const list = [...new Set((urls || []).filter(Boolean))];
  let lastError = 'tidak ada URL';
  for (const u of list) {
    try {
      const r = await fetch(u, { headers });
      if (!r.ok) {
        lastError = `HTTP ${r.status}`;
        try { await r.arrayBuffer(); } catch {}
        continue;
      }
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < minBytes) { lastError = 'respons kosong'; continue; }
      return { buf, url: u, contentType: r.headers.get('content-type') || '' };
    } catch (e) {
      lastError = e?.message || String(e);
    }
  }
  return { error: lastError };
}

// small in-memory buffer cache so preview + download of the same video fetches once
const videoBufCache = new Map(); // `${id}:${q}` -> { buf, contentType, at }

function getCachedBuf(key) {
  const hit = videoBufCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > VIDEO_CACHE_TTL_MS) { videoBufCache.delete(key); return null; }
  return hit;
}

function setCachedBuf(key, val) {
  if (videoBufCache.size >= 10) {
    const oldest = videoBufCache.keys().next().value;
    videoBufCache.delete(oldest);
  }
  videoBufCache.set(key, { ...val, at: Date.now() });
}

// ------------------------------------------------------------------ API
async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === '/api/health') {
    return json(res, 200, {
      ok: true, chromeReady: chrome.ready, time: new Date().toISOString(),
      cacheSize: profileCache.size, cacheTtlMs: CACHE_TTL_MS,
    });
  }

  if (p === '/api/profile') {
    const username = url.searchParams.get('username');
    if (!username) throw new UserError('Parameter username wajib diisi.', 400);
    const force = ['1', 'true', 'yes'].includes(String(url.searchParams.get('force') || '').toLowerCase());
    const { data, cached } = await getProfile(username, { force });
    return json(res, 200, {
      ok: true, cached, fetched_at: new Date().toISOString(),
      captured_at: data.captured_at, meta: data.meta,
      profile: data.profile, videos: data.videos,
    });
  }

  if (p === '/api/video') {
    const username = url.searchParams.get('username');
    const id = url.searchParams.get('id');
    if (!username || !id) throw new UserError('Parameter username dan id wajib diisi.', 400);
    const { data, cached } = await getProfile(username);
    const video = data.videos.find((v) => v.id === String(id));
    if (!video) throw new UserError('Video tidak ditemukan di daftar profil yang diambil. Muat ulang data lalu coba lagi.', 404);
    return json(res, 200, {
      ok: true, cached, captured_at: data.captured_at, profile: data.profile, video,
    });
  }

  if (p === '/api/download') {
    const username = url.searchParams.get('username');
    const id = url.searchParams.get('id');
    const type = url.searchParams.get('type') || 'video';
    const inline = url.searchParams.get('inline') === '1';
    if (!username || !id) throw new UserError('Parameter username dan id wajib diisi.', 400);

    const { data } = await getProfile(username);
    const video = data.videos.find((v) => v.id === String(id));
    if (!video) throw new UserError('Video tidak ditemukan. Muat ulang data lalu coba lagi.', 404);

    const uname = safeName(data.profile.username || username);
    const vid = safeName(video.id || id);

    if (type === 'json') {
      const payload = Buffer.from(JSON.stringify({ profile: data.profile, video, captured_at: data.captured_at }, null, 2), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': payload.length,
        'Content-Disposition': `attachment; filename="tiktok_${uname}_${vid}.json"`,
        'Cache-Control': 'no-store',
      });
      return res.end(payload);
    }

    if (type === 'cover') {
      const coverUrl = video.cover || video.dynamic_cover;
      if (!coverUrl) throw new UserError('Video ini tidak memiliki gambar cover.', 404);
      const got = await fetchFirst([coverUrl], { headers: IMAGE_HEADERS, minBytes: 500 });
      if (got.error) throw new UserError(`Gagal mengunduh cover dari TikTok (${got.error}). Coba muat ulang data.`, 502);
      res.writeHead(200, {
        'Content-Type': got.contentType || 'image/jpeg',
        'Content-Length': got.buf.length,
        'Content-Disposition': `attachment; filename="tiktok_${uname}_${vid}_cover.jpg"`,
        'Cache-Control': 'no-store',
      });
      return res.end(got.buf);
    }

    // video
    const sources = Array.isArray(video.sources) ? video.sources : [];
    const qRaw = url.searchParams.get('q');
    let qIdx = qRaw !== null && qRaw !== '' ? Number(qRaw) : 0;
    if (!Number.isInteger(qIdx) || qIdx < 0 || qIdx >= sources.length) qIdx = 0;

    const allUrls = [];
    if (sources[qIdx]) allUrls.push(...sources[qIdx].urls);
    for (let i = 0; i < sources.length; i++) if (i !== qIdx) allUrls.push(...sources[i].urls);
    allUrls.push(...(video.fallback_urls || []));
    const candidates = [...new Set(allUrls.filter(Boolean))];

    if (!candidates.length) {
      throw new UserError('Video ini tidak memiliki sumber video (kemungkinan postingan foto). Coba video lain.', 422);
    }

    const cacheKey = `${video.id}:${qIdx}`;
    let got = getCachedBuf(cacheKey);
    if (!got) {
      const fetched = await fetchFirst(candidates, { headers: DOWNLOAD_HEADERS, minBytes: 10000 });
      if (fetched.error) {
        throw new UserError(`Gagal mengunduh video dari server TikTok (${fetched.error}). URL video mungkin sudah kedaluwarsa — muat ulang data lalu coba lagi.`, 502);
      }
      got = { buf: fetched.buf, contentType: fetched.contentType || 'video/mp4' };
      setCachedBuf(cacheKey, got);
    }

    res.writeHead(200, {
      'Content-Type': got.contentType || 'video/mp4',
      'Content-Length': got.buf.length,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="tiktok_${uname}_${vid}.mp4"`,
      'Cache-Control': 'no-store',
    });
    return res.end(got.buf);
  }

  if (p === '/api/image') {
    const raw = url.searchParams.get('url');
    if (!raw) throw new UserError('Parameter url wajib diisi.', 400);
    let target;
    try { target = new URL(raw); } catch { throw new UserError('URL gambar tidak valid.', 400); }
    if (target.protocol !== 'https:' || !hostAllowed(target.hostname)) {
      throw new UserError('Host gambar tidak diizinkan.', 400);
    }
    let r;
    try {
      r = await fetch(target.href, { headers: IMAGE_HEADERS, redirect: 'follow' });
    } catch (e) {
      throw new UserError(`Gagal mengambil gambar: ${e?.message || e}`, 502);
    }
    if (!r.ok) {
      try { await r.arrayBuffer(); } catch {}
      throw new UserError(`Gagal mengambil gambar (HTTP ${r.status}).`, 502);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(200, {
      'Content-Type': r.headers.get('content-type') || 'image/jpeg',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=300',
    });
    return res.end(buf);
  }

  throw new UserError('Endpoint API tidak ditemukan.', 404);
}

// ------------------------------------------------------------------ static
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);

function serveStatic(res, pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) {
    const body = Buffer.from('Halaman tidak ditemukan.', 'utf8');
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
    return res.end(body);
  }
  const [file, contentType] = entry;
  let buf;
  try {
    buf = fs.readFileSync(path.join(PUBLIC_DIR, file));
  } catch {
    const body = Buffer.from(`File ${file} belum ada di folder public/.`, 'utf8');
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
    return res.end(body);
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Cache-Control': 'no-cache',
  });
  res.end(buf);
}

// ------------------------------------------------------------------ server
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad request');
  }

  res.on('finish', () => {
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/image') {
      const ms = Date.now() - started;
      const target = url.pathname === '/api/profile' || url.pathname === '/api/video' || url.pathname === '/api/download'
        ? `?username=${url.searchParams.get('username') || ''}${url.searchParams.get('id') ? '&id=' + url.searchParams.get('id') : ''}${url.searchParams.get('type') ? '&type=' + url.searchParams.get('type') : ''}`
        : '';
      console.log(`${new Date().toISOString().slice(11, 19)} ${req.method} ${url.pathname}${target} -> ${res.statusCode} (${ms}ms)`);
    }
  });

  if (req.method !== 'GET') {
    return json(res, 405, { ok: false, error: 'Metode tidak didukung. Gunakan GET.' });
  }

  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return serveStatic(res, url.pathname);
  } catch (err) {
    const status = err instanceof UserError ? err.status : 500;
    const message = err?.message || 'Terjadi kesalahan pada server.';
    if (status >= 500 && !(err instanceof UserError)) console.error('[error]', url.pathname, err);
    if (res.headersSent) { try { res.end(); } catch {} return; }
    return json(res, status, { ok: false, error: message });
  }
});

server.listen(PORT, HOST, () => {
  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
  console.log(`TikTok Profile Web berjalan di http://${shownHost}:${PORT}`);
  console.log('Tekan Ctrl+C untuk berhenti.');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} sudah dipakai. Jalankan dengan port lain, contoh: PORT=8788 node server.mjs`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { server.close(); } catch {}
  try { await chrome.stop(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
