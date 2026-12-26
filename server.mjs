#!/usr/bin/env node
/**
 * TikTok Profile Web — server.mjs
 *
 * Zero-dependency Node HTTP server:
 *   - serves the static UI in ./public
 *   - GET /api/profile?username=...                 profile + videos (Chrome headless, cached)
 *   - GET /api/search?q=...&force=1                 keyword video search (Chrome headless, cached)
 *   - GET /api/video?id=...&username=...            single video detail
 *   - GET /api/download?id=&username=&type=video|audio|cover|json&q=<sourceIndex>&inline=1
 *   - GET /api/image?url=...                        image proxy for tiktokcdn images
 *   - GET /api/health
 *
 * Run:  node server.mjs        (open http://127.0.0.1:8787)
 * Env:  PORT, HOST, CACHE_TTL_MS, CHROME_PORT, CHROME_PATH, FFMPEG_PATH
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ChromeManager, captureProfile, captureSearch, normalizeUsername, normalizeQuery, UserError, UA,
} from './lib/tiktok.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 5 * 60 * 1000);
const CHROME_PORT = Number(process.env.CHROME_PORT || 9345);
const VIDEO_CACHE_TTL_MS = 10 * 60 * 1000;
const VIDEO_INDEX_MAX = 4000;

const DOWNLOAD_HEADERS = { 'User-Agent': UA, Referer: 'https://www.tiktok.com/', Accept: '*/*' };
const IMAGE_HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.tiktok.com/',
  Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
};
const IMAGE_HOST_SUFFIXES = [
  '.tiktokcdn.com', '.tiktokcdn-us.com', '.tiktokcdn-eu.com',
  '.tiktokv.com', '.ibytedtos.com', '.ibyteimg.com', '.byteicdn.com', '.muscdn.com',
];

const chrome = new ChromeManager({ port: CHROME_PORT });

// ------------------------------------------------------------------ ffmpeg (MP3)
function findFfmpeg() {
  const env = process.env.FFMPEG_PATH || process.env.FFMPEG_BIN;
  if (env) return env;
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}
const FFMPEG = findFfmpeg();

function probeFfmpeg() {
  try {
    const r = spawnSync(FFMPEG, ['-hide_banner', '-version'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    if (r.error) return { available: false, error: r.error.message };
    if (r.status !== 0) return { available: false, error: `exit ${r.status}` };
    const out = String(r.stdout || '');
    if (!/libmp3lame/i.test(out + String(r.stderr || ''))) {
      // -version does not list encoders; check encoder availability separately
      const enc = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (enc.error || !/libmp3lame/i.test(String(enc.stdout || ''))) {
        return { available: false, error: 'libmp3lame tidak tersedia di ffmpeg ini' };
      }
    }
    return { available: true, version: out.split(/\r?\n/)[0].trim() };
  } catch (e) {
    return { available: false, error: e?.message || String(e) };
  }
}
const ffmpegInfo = probeFfmpeg();

// ------------------------------------------------------------------ caches + queue
const profileCache = new Map(); // key -> { data, at }
const searchCache = new Map();  // key -> { data, at }
const inflight = new Map();     // `p:<key>` / `s:<key>` -> Promise
const videoIndex = new Map();   // videoId -> { video, username, profile, query, at }
let captureChain = Promise.resolve();

function enqueue(task) {
  const run = captureChain.then(task, task);
  captureChain = run.catch(() => {});
  return run;
}

function indexVideo(video, { profile = null, query = null } = {}) {
  const id = String(video?.id || '');
  if (!id) return;
  const username = video.author?.username || profile?.username || '';
  videoIndex.delete(id);
  videoIndex.set(id, {
    video, username, profile, query: query || null, at: Date.now(),
  });
  if (videoIndex.size > VIDEO_INDEX_MAX) {
    const oldest = videoIndex.keys().next().value;
    videoIndex.delete(oldest);
  }
}

async function getProfile(rawUsername, { force = false } = {}) {
  const uname = normalizeUsername(rawUsername);
  const key = uname.toLowerCase();
  const hit = profileCache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) return { data: hit.data, cached: true };

  const flightKey = `p:${key}`;
  let p = inflight.get(flightKey);
  if (!p) {
    p = enqueue(async () => {
      const data = await captureProfile(chrome, uname, { scrollRounds: 2 });
      for (const v of data.videos) indexVideo(v, { profile: data.profile });
      profileCache.set(key, { data, at: Date.now() });
      return data;
    }).finally(() => inflight.delete(flightKey));
    inflight.set(flightKey, p);
  }
  const data = await p;
  return { data, cached: false };
}

async function getSearch(rawQuery, { force = false } = {}) {
  const query = normalizeQuery(rawQuery);
  const key = query.toLowerCase();
  const hit = searchCache.get(key);
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) return { data: hit.data, cached: true };

  const flightKey = `s:${key}`;
  let p = inflight.get(flightKey);
  if (!p) {
    p = enqueue(async () => {
      const data = await captureSearch(chrome, query, { scrollRounds: 2 });
      for (const v of data.videos) indexVideo(v, { query: data.query });
      searchCache.set(key, { data, at: Date.now() });
      return data;
    }).finally(() => inflight.delete(flightKey));
    inflight.set(flightKey, p);
  }
  const data = await p;
  return { data, cached: false };
}

async function resolveVideo(rawId, rawUsername) {
  const id = String(rawId || '').trim();
  if (!/^[0-9]{6,25}$/.test(id)) throw new UserError('Parameter id (ID video) tidak valid.', 400);
  const hit = videoIndex.get(id);
  if (hit) return hit;
  if (rawUsername) {
    const { data } = await getProfile(rawUsername);
    const video = data.videos.find((v) => v.id === id);
    if (video) {
      return { video, username: data.profile.username, profile: data.profile, query: null, at: Date.now() };
    }
  }
  throw new UserError('Video tidak ditemukan. Muat ulang data lalu coba lagi.', 404);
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

// small in-memory caches so preview + download of the same video/MP3 fetches once
const videoBufCache = new Map(); // `${id}:${q}` -> { buf, contentType, at }
const mp3BufCache = new Map();   // id -> { buf, at }

function cacheGet(cache, key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > VIDEO_CACHE_TTL_MS) { cache.delete(key); return null; }
  return hit;
}
function cacheSet(cache, key, val, max) {
  if (cache.size >= max) cache.delete(cache.keys().next().value);
  cache.set(key, { ...val, at: Date.now() });
}

/** Fetch the video bytes for the chosen quality index (0 = highest bitrate). */
async function getVideoBuffer(video, qRaw) {
  const sources = Array.isArray(video.sources) ? video.sources : [];
  let qIdx = qRaw !== null && qRaw !== undefined && qRaw !== '' ? Number(qRaw) : 0;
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
  let got = cacheGet(videoBufCache, cacheKey);
  if (!got) {
    const fetched = await fetchFirst(candidates, { headers: DOWNLOAD_HEADERS, minBytes: 10000 });
    if (fetched.error) {
      throw new UserError(`Gagal mengunduh video dari server TikTok (${fetched.error}). URL video mungkin sudah kedaluwarsa — muat ulang data lalu coba lagi.`, 502);
    }
    got = { buf: fetched.buf, contentType: fetched.contentType || 'video/mp4' };
    cacheSet(videoBufCache, cacheKey, got, 10);
  }
  return { ...got, qIdx };
}

/** Extract the video's audio track to MP3 (192 kbps, libmp3lame) using ffmpeg via pipes. */
function extractMp3(video, videoBuf) {
  if (!ffmpegInfo.available) {
    throw new UserError('Fitur MP3 membutuhkan ffmpeg di server. Pasang ffmpeg (dengan libmp3lame) atau set FFMPEG_PATH lalu restart server.', 503);
  }
  return new Promise((resolve, reject) => {
    const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();
    const title = (clean(video.music?.title) || clean(video.desc) || 'TikTok audio').slice(0, 120);
    const artist = (clean(video.music?.author) || clean(video.author?.username) || 'TikTok').slice(0, 80);
    const args = [
      '-hide_banner', '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vn',
      '-c:a', 'libmp3lame', '-b:a', '192k',
      '-id3v2_version', '3',
      '-metadata', `title=${title}`,
      '-metadata', `artist=${artist}`,
      '-f', 'mp3', 'pipe:1',
    ];
    let p;
    try {
      p = spawn(FFMPEG, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return reject(new UserError('Gagal menjalankan ffmpeg: ' + (e?.message || e), 500));
    }
    const out = [];
    const err = [];
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { p.kill(); } catch {}
      finish(reject, new UserError('Konversi MP3 memakan waktu terlalu lama. Coba lagi.', 504));
    }, 90000);

    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('error', (e) => {
      if (e?.code === 'ENOENT') {
        finish(reject, new UserError('ffmpeg tidak ditemukan di server. Pasang ffmpeg atau set FFMPEG_PATH lalu restart server.', 503));
      } else {
        finish(reject, new UserError('Gagal menjalankan ffmpeg: ' + (e?.message || e), 500));
      }
    });
    p.on('close', (code) => {
      if (settled) return;
      const buf = Buffer.concat(out);
      const errText = Buffer.concat(err).toString('utf8').trim();
      if (code === 0 && buf.length > 1000) return finish(resolve, buf);
      const lower = errText.toLowerCase();
      const noAudio = lower.includes('does not contain any stream')
        || lower.includes('matches no streams')
        || lower.includes('stream map')
        || (lower.includes('audio') && lower.includes('not found'))
        || (lower.includes('output file') && lower.includes('stream'));
      if (noAudio) {
        return finish(reject, new UserError('Video ini tidak memiliki trek audio, jadi MP3 tidak bisa dibuat.', 422));
      }
      const tail = errText ? errText.split(/\r?\n/).filter(Boolean).pop().slice(0, 200) : `ffmpeg exit ${code}`;
      finish(reject, new UserError(`Gagal membuat MP3: ${tail}`, 500));
    });
    p.stdin.on('error', () => {});
    p.stdin.end(videoBuf);
  });
}

// ------------------------------------------------------------------ API
async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === '/api/health') {
    return json(res, 200, {
      ok: true,
      chromeReady: chrome.ready,
      time: new Date().toISOString(),
      cacheSize: profileCache.size,
      searchCacheSize: searchCache.size,
      indexedVideos: videoIndex.size,
      cacheTtlMs: CACHE_TTL_MS,
      ffmpeg: { available: ffmpegInfo.available, version: ffmpegInfo.version || null },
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

  if (p === '/api/search') {
    const q = url.searchParams.get('q');
    if (!q) throw new UserError('Parameter q (kata kunci) wajib diisi.', 400);
    const force = ['1', 'true', 'yes'].includes(String(url.searchParams.get('force') || '').toLowerCase());
    const { data, cached } = await getSearch(q, { force });
    return json(res, 200, {
      ok: true, cached, fetched_at: new Date().toISOString(),
      query: data.query, captured_at: data.captured_at, meta: data.meta,
      users: data.users, videos: data.videos,
    });
  }

  if (p === '/api/video') {
    const id = url.searchParams.get('id');
    const username = url.searchParams.get('username');
    if (!id) throw new UserError('Parameter id (ID video) wajib diisi.', 400);
    const entry = await resolveVideo(id, username);
    return json(res, 200, {
      ok: true, video: entry.video, profile: entry.profile || null,
      author: entry.video.author || null, query: entry.query || null,
    });
  }

  if (p === '/api/download') {
    const id = url.searchParams.get('id');
    const username = url.searchParams.get('username');
    const type = url.searchParams.get('type') || 'video';
    const inline = url.searchParams.get('inline') === '1';
    const qRaw = url.searchParams.get('q');
    if (!id) throw new UserError('Parameter id (ID video) wajib diisi.', 400);

    const entry = await resolveVideo(id, username);
    const video = entry.video;
    const uname = safeName(entry.username || video.author?.username || username);
    const vid = safeName(video.id || id);

    if (type === 'json') {
      const payload = Buffer.from(JSON.stringify({
        source: {
          origin: entry.profile ? 'profile' : (entry.query ? 'search' : 'index'),
          username: entry.username || null,
          query: entry.query || null,
          captured_at: entry.at ? new Date(entry.at).toISOString() : null,
        },
        profile: entry.profile || null,
        video,
      }, null, 2), 'utf8');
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

    if (type === 'audio') {
      let mp3 = cacheGet(mp3BufCache, video.id);
      if (!mp3) {
        const { buf: videoBuf } = await getVideoBuffer(video, qRaw);
        const mp3Buf = await extractMp3(video, videoBuf);
        mp3 = { buf: mp3Buf };
        cacheSet(mp3BufCache, video.id, mp3, 6);
      }
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': mp3.buf.length,
        'Content-Disposition': `attachment; filename="tiktok_${uname}_${vid}.mp3"`,
        'Cache-Control': 'no-store',
      });
      return res.end(mp3.buf);
    }

    if (type !== 'video') throw new UserError('Parameter type tidak dikenal. Gunakan video, audio, cover, atau json.', 400);

    const got = await getVideoBuffer(video, qRaw);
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
      const q = url.searchParams;
      const target = q.get('username') || q.get('q') || q.get('id')
        ? `?${q.get('q') !== null ? 'q=' + q.get('q') : 'username=' + (q.get('username') || '')}${q.get('id') ? '&id=' + q.get('id') : ''}${q.get('type') ? '&type=' + q.get('type') : ''}`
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
  console.log(ffmpegInfo.available
    ? `ffmpeg: ${ffmpegInfo.version} (unduhan MP3 aktif)`
    : `ffmpeg: TIDAK tersedia (${ffmpegInfo.error}) — unduhan MP3 nonaktif; pasang ffmpeg atau set FFMPEG_PATH`);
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
