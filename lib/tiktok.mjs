// lib/tiktok.mjs — capture TikTok profile + videos through a persistent headless Chrome (CDP).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function normalizeUsername(input) {
  let s = String(input || '').trim();
  if (!s) throw new UserError('Username TikTok wajib diisi.', 400);
  const mUrl = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)/i);
  if (mUrl) {
    s = mUrl[1];
  } else {
    s = s.replace(/^@+/, '').split(/[?#/]/)[0];
  }
  if (!/^[A-Za-z0-9._]{2,24}$/.test(s)) {
    throw new UserError('Username TikTok tidak valid. Gunakan huruf, angka, titik, atau underscore (2–24 karakter).', 400);
  }
  return s;
}

export function normalizeQuery(input) {
  const s = String(input || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) throw new UserError('Kata kunci pencarian wajib diisi.', 400);
  if (s.length < 2) throw new UserError('Kata kunci terlalu pendek (minimal 2 karakter).', 400);
  if (s.length > 80) throw new UserError('Kata kunci terlalu panjang (maksimal 80 karakter).', 400);
  return s;
}

export function findChrome() {
  const env = process.env.CHROME_PATH || process.env.CHROME_BIN;
  if (env && fs.existsSync(env)) return env;
  const candidates = [];
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env['LOCALAPPDATA'] || '';
    candidates.push(
      path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium');
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return process.platform === 'win32' ? 'chrome.exe' : 'google-chrome';
}

// ------------------------------------------------------------------ Chrome manager
export class ChromeManager {
  constructor({ port = 9345 } = {}) {
    this.port = port;
    this.proc = null;
    this.profileDir = null;
    this.ready = false;
    this._launching = null;
  }

  async ensure() {
    if (this.ready) return;
    if (!this._launching) {
      this._launching = this._launch().finally(() => { this._launching = null; });
    }
    await this._launching;
  }

  async _launch() {
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktokweb_chrome_'));
    this.profileDir = profileDir;
    const sandboxArgs = process.platform === 'linux'
      ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
      : [];
    const args = [
      '--headless=new',
      `--remote-debugging-port=${this.port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--lang=id-ID',
      '--window-size=1366,900',
      `--user-agent=${UA}`,
      '--mute-audio',
      ...sandboxArgs,
      'about:blank',
    ];
    this.proc = spawn(findChrome(), args, { stdio: 'ignore' });
    this.proc.on('exit', () => { this.ready = false; this.proc = null; });
    this.proc.on('error', () => { this.ready = false; });
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/json/version`);
        if (r.ok) { this.ready = true; return; }
      } catch {}
      await sleep(250);
    }
    throw new UserError('Chrome headless gagal dijalankan. Pastikan Chrome/Edge terpasang (atau set CHROME_PATH).', 500);
  }

  async newTab() {
    await this.ensure();
    const r = await fetch(`http://127.0.0.1:${this.port}/json/new?about:blank`, { method: 'PUT' });
    if (!r.ok) throw new Error('Gagal membuat tab Chrome: HTTP ' + r.status);
    const t = await r.json();
    return { id: t.id, wsUrl: t.webSocketDebuggerUrl };
  }

  async closeTab(id) {
    try { await fetch(`http://127.0.0.1:${this.port}/json/close/${id}`); } catch {}
  }

  async stop() {
    const p = this.proc;
    this.proc = null;
    this.ready = false;
    if (p) { try { p.kill(); } catch {} }
    await sleep(600);
    if (this.profileDir) { try { fs.rmSync(this.profileDir, { recursive: true, force: true }); } catch {} }
  }
}

// ------------------------------------------------------------------ CDP client
async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('WebSocket CDP gagal terhubung'));
  });
  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message || JSON.stringify(msg.error))) : p.resolve(msg.result);
    } else if (msg.method) {
      const list = listeners.get(msg.method);
      if (list) for (const fn of list) { try { fn(msg.params); } catch {} }
    }
  };
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
    },
    close() { try { ws.close(); } catch {} },
  };
}

// ------------------------------------------------------------------ normalization
/**
 * Extract TikTok Shop product links ("keranjang kuning") from item.anchors.
 * The raw format nests JSON strings twice:
 *   anchor.type === 35 -> extra (JSON array string) -> { id, type: 33, component_key: "anchor_shop",
 *     extra (JSON string) -> { product_id, title, price, cover_url, seo_url, skus, categories, ... } }
 * `product_id` inside the inner JSON is a large number that loses precision in JS, so the
 * string `id` of the wrapper is preferred. Prices are often 0 for logged-out requests.
 */
function extractProductAnchors(it) {
  const parsedJson = (v) => {
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return null; }
  };
  const out = [];
  const seen = new Set();
  const anchors = Array.isArray(it.anchors) ? it.anchors : [];
  for (const a of anchors) {
    if (!a || typeof a !== 'object' || Number(a.type) !== 35) continue;
    const outer = parsedJson(a.extra);
    const wrappers = Array.isArray(outer) ? outer : outer && typeof outer === 'object' ? [outer] : [];
    for (const w of wrappers) {
      if (!w || typeof w !== 'object') continue;
      const inner = parsedJson(w.extra);
      if (!inner || typeof inner !== 'object' || Array.isArray(inner)) continue;
      const comp = String(w.component_key || '');
      // only shopping anchors (anchor_shop / product); skip unrelated type-35 anchors if any
      if (comp && !/shop|product|ecom/i.test(comp) && !inner.product_id && !inner.seo_url) continue;
      let pid = w.id != null ? String(w.id) : '';
      if (!pid && inner.product_id != null) pid = String(inner.product_id);
      if (!pid && typeof inner.seo_url === 'string') {
        const m = inner.seo_url.match(/\/pdp\/(?:[^/?#]+\/)?(\d{6,})/);
        if (m) pid = m[1];
      }
      const title = String(inner.title || inner.elastic_title || w.keyword || '').trim();
      if (!pid && !title) continue;
      const key = pid || title;
      if (seen.has(key)) continue;
      seen.add(key);
      const imgUrl = Array.isArray(inner.img_url) && inner.img_url[0] ? String(inner.img_url[0]) : '';
      const cover = String(inner.cover_url || imgUrl || '');
      const url = [inner.seo_url, inner.short_url, inner.final_url, inner.detail_url]
        .map((u) => String(u || '').trim())
        .find((u) => /^https?:\/\//i.test(u)) || '';
      const priceNum = Number(inner.price);
      const marketNum = Number(inner.market_price);
      const cats = Array.isArray(inner.categories)
        ? inner.categories.map((c) => String(c?.category_name || '').trim()).filter(Boolean)
        : [];
      const iconUrls = Array.isArray(a.icon?.urlList) ? a.icon.urlList : (Array.isArray(w.icon?.url_list) ? w.icon.url_list : []);
      out.push({
        id: pid,
        title,
        cover,
        url,
        source: String(inner.source || 'TikTok Shop'),
        price: Number.isFinite(priceNum) && priceNum > 0 ? priceNum : null,
        currency: inner.currency ? String(inner.currency) : null,
        skus: Array.isArray(inner.skus) ? inner.skus.length : null,
        category: cats.join(' > '),
        icon: iconUrls[0] ? String(iconUrls[0]) : '',
      });
    }
  }
  return out;
}

function normalizeVideo(it, authorUsername) {
  const id = String(it.id || '');
  const author = it.author || {};
  const uname = author.uniqueId || authorUsername || '';
  const createUnix = Number(it.createTime) || 0;
  const textExtra = Array.isArray(it.textExtra) ? it.textExtra : [];
  const hashtags = textExtra.filter((t) => t.type === 1 && t.hashtagName && !t.isCommerce).map((t) => t.hashtagName);
  const productHashtags = textExtra.filter((t) => t.type === 1 && t.hashtagName && t.isCommerce).map((t) => t.hashtagName);
  const mentions = textExtra.filter((t) => t.type === 0).map((t) => t.userUniqueId || t.hashtagName).filter(Boolean);
  const stats = it.stats || {};
  const v = it.video || {};
  const sources = (v.bitrateInfo || [])
    .map((b) => ({
      gear: b.GearName || '',
      width: b.PlayAddr?.Width ?? null,
      height: b.PlayAddr?.Height ?? null,
      bitrate: b.Bitrate ?? null,
      size: b.PlayAddr?.DataSize ?? null,
      urls: Array.isArray(b.PlayAddr?.UrlList) ? b.PlayAddr.UrlList : [],
    }))
    .filter((s) => s.urls.length)
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  const rawFallbacks = [v.playAddr, v.downloadAddr, ...(v.PlayAddrStruct?.UrlList || [])].filter(Boolean);
  const seen = new Set();
  const fallbackUrls = rawFallbacks.filter((u) => (seen.has(u) ? false : (seen.add(u), true)));

  return {
    id,
    url: uname ? `https://www.tiktok.com/@${uname}/video/${id}` : `https://www.tiktok.com/video/${id}`,
    author: {
      id: String(author.id || ''),
      username: uname,
      nickname: author.nickname || '',
      avatar: author.avatarMedium || author.avatarLarger || author.avatarThumb || '',
      verified: !!author.verified,
    },
    desc: it.desc || '',
    hashtags,
    product_hashtags: productHashtags,
    mentions,
    create_time: createUnix,
    create_time_utc: createUnix ? new Date(createUnix * 1000).toISOString() : null,
    create_time_wib: createUnix ? new Date(createUnix * 1000 + 7 * 3600 * 1000).toISOString().replace('Z', '+07:00') : null,
    duration: v.duration ?? null,
    width: v.width ?? null,
    height: v.height ?? null,
    ratio: v.ratio ?? null,
    stats: {
      plays: Number(stats.playCount || 0),
      likes: Number(stats.diggCount || 0),
      comments: Number(stats.commentCount || 0),
      shares: Number(stats.shareCount || 0),
      saves: Number(stats.collectCount || 0),
      reposts: Number(it.statsV2?.repostCount || 0),
    },
    music: {
      id: String(it.music?.id || ''),
      title: it.music?.title || '',
      author: it.music?.authorName || '',
      duration: it.music?.duration ?? null,
      original: !!it.music?.original,
      play_url: it.music?.playUrl || '',
    },
    cover: v.originCover || v.cover || '',
    dynamic_cover: v.dynamicCover || '',
    is_pinned: !!it.isPinnedItem,
    is_ad: !!it.isAd,
    is_aigc: !!it.ShowAIGC || !!it.AIGCDescription,
    duet_enabled: !!it.duetEnabled,
    stitch_enabled: !!it.stitchEnabled,
    share_enabled: !!it.shareEnabled,
    product_anchors: extractProductAnchors(it),
    sources,
    fallback_urls: fallbackUrls,
  };
}

function normalizeProfile(userDetail, firstItem, username) {
  const ud = userDetail || {};
  const user = ud.user || {};
  const fa = firstItem?.author || {};
  const rawStats = ud.statsV2 || ud.stats || firstItem?.authorStatsV2 || firstItem?.authorStats || {};
  const uname = user.uniqueId || fa.uniqueId || username;
  return {
    id: String(user.id || fa.id || ''),
    username: uname,
    nickname: user.nickname || fa.nickname || uname,
    avatar: user.avatarLarger || user.avatarMedium || fa.avatarLarger || fa.avatarMedium || '',
    signature: user.signature || '',
    verified: !!user.verified,
    private_account: !!user.privateAccount,
    tt_seller: !!user.ttSeller,
    region: user.region || null,
    language: user.language || null,
    sec_uid: user.secUid || '',
    stats: {
      followers: Number(rawStats.followerCount || 0),
      following: Number(rawStats.followingCount || 0),
      likes: Number(rawStats.heartCount ?? rawStats.heart ?? 0),
      videos: Number(rawStats.videoCount || 0),
    },
    url: `https://www.tiktok.com/@${uname}`,
  };
}

// ------------------------------------------------------------------ capture
/**
 * Load a TikTok profile in a fresh tab and return normalized profile + videos.
 * Throws UserError on invalid/unknown user or if TikTok didn't send its item list.
 */
export async function captureProfile(chrome, username, { scrollRounds = 2 } = {}) {
  const uname = normalizeUsername(username);
  const tab = await chrome.newTab();
  let cdp;
  try {
    cdp = await connectCdp(tab.wsUrl);
    const apiResponses = [];
    cdp.on('Network.responseReceived', (p) => {
      const r = p.response;
      if (r.url && r.url.includes('tiktok.com/api/') && r.status === 200) {
        apiResponses.push({ requestId: p.requestId, url: r.url, status: r.status });
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.setUserAgentOverride', { userAgent: UA, acceptLanguage: 'id-ID,id;q=0.9,en;q=0.8' });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true });
      return r?.result?.value;
    };

    await cdp.send('Page.navigate', { url: `https://www.tiktok.com/@${uname}` });

    const itemResponses = () => apiResponses.filter((a) => a.url.includes('/api/post/item_list'));

    // Wait for the first item list response. Probe the page every ~2 s so
    // "account not found" / captcha pages fail fast instead of waiting 30 s.
    const deadline = Date.now() + 30000;
    let ticks = 0;
    let earlyError = null;
    while (Date.now() < deadline && itemResponses().length === 0) {
      await sleep(500);
      if (++ticks % 4 !== 0) continue;
      let probe = '';
      try {
        probe = await evaluate(`(() => (document.title || '') + '\\n' + (document.body ? document.body.innerText.slice(0, 1500) : ''))()`);
      } catch { continue; }
      const lower = String(probe || '').toLowerCase();
      if (lower.includes("couldn't find this account") || lower.includes('couldn’t find this account') || lower.includes('tidak dapat menemukan akun')) {
        earlyError = { message: `Akun @${uname} tidak ditemukan di TikTok.`, status: 404 };
        break;
      }
      if (lower.includes('captcha') || lower.includes('security check') || lower.includes('masalah keamanan') || lower.includes('verifikasi keamanan')) {
        earlyError = { message: 'TikTok menampilkan verifikasi keamanan (captcha). Coba lagi beberapa saat lagi.', status: 502 };
        break;
      }
    }
    if (earlyError) throw new UserError(earlyError.message, earlyError.status);
    await sleep(2200);

    // Scroll to trigger extra pages (each successful scroll adds another item_list call)
    let roundsDone = 0;
    for (let i = 0; i < scrollRounds; i++) {
      const before = itemResponses().length;
      await evaluate('window.scrollTo(0, document.body.scrollHeight)');
      const until = Date.now() + 3500;
      while (Date.now() < until && itemResponses().length === before) await sleep(300);
      if (itemResponses().length === before) break;
      roundsDone++;
      await sleep(900);
    }

    const page = await evaluate(`(() => {
      const el = document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__');
      const body = document.body ? document.body.innerText : '';
      return {
        url: location.href,
        title: document.title,
        universal: el ? el.textContent : null,
        bodySample: body.slice(0, 3000),
      };
    })()`);

    // Gather response bodies
    const itemBodies = [];
    for (const a of itemResponses()) {
      try {
        const b = await cdp.send('Network.getResponseBody', { requestId: a.requestId });
        let body = b.body;
        if (b.base64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
        itemBodies.push(body);
      } catch {}
    }

    let universal = null;
    try { universal = page?.universal ? JSON.parse(page.universal) : null; } catch {}
    const userDetail = universal?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo || null;

    const byId = new Map();
    for (const body of itemBodies) {
      let parsed;
      try { parsed = JSON.parse(body); } catch { continue; }
      for (const it of parsed.itemList || []) {
        if (it && it.id && !byId.has(String(it.id))) byId.set(String(it.id), it);
      }
    }

    if (!byId.size) {
      const title = page?.title || '';
      const body = page?.bodySample || '';
      const lower = (title + ' ' + body).toLowerCase();
      if (lower.includes("couldn't find this account") || lower.includes('tidak dapat menemukan akun') || lower.includes('couldn’t find this account')) {
        throw new UserError(`Akun @${uname} tidak ditemukan di TikTok.`, 404);
      }
      if (lower.includes('verify') || lower.includes('captcha') || lower.includes('masalah keamanan') || lower.includes('security check')) {
        throw new UserError('TikTok menampilkan verifikasi keamanan (captcha). Coba lagi beberapa saat lagi.', 502);
      }
      throw new UserError('TikTok tidak mengirim daftar video untuk profil ini (profil privat/kosong, atau diblokir sementara). Coba lagi.', 502);
    }

    const rawItems = [...byId.values()];
    const firstItem = rawItems[0];
    const profile = normalizeProfile(userDetail, firstItem, uname);
    const videos = rawItems
      .map((it) => normalizeVideo(it, profile.username))
      .sort((a, b) => b.create_time - a.create_time);

    return {
      username: profile.username,
      profile,
      videos,
      captured_at: new Date().toISOString(),
      meta: { pages_loaded: itemResponses().length, extra_scroll_rounds: roundsDone, final_url: page?.url || '' },
    };
  } finally {
    try { if (cdp) cdp.close(); } catch {}
    await chrome.closeTab(tab.id);
  }
}

// ------------------------------------------------------------------ keyword search
/**
 * Search TikTok videos by keyword in a fresh tab and return normalized videos + related users.
 * TikTok's logged-out web search sometimes answers with an empty 200 on the first request;
 * when that happens we click "Coba lagi" / reload and wait for the real result payload.
 */
export async function captureSearch(chrome, rawQuery, { scrollRounds = 2 } = {}) {
  const query = normalizeQuery(rawQuery);
  const tab = await chrome.newTab();
  let cdp;
  try {
    cdp = await connectCdp(tab.wsUrl);
    const records = []; // { requestId, url, body, json, error }
    const byReq = new Map();

    cdp.on('Network.responseReceived', (p) => {
      const r = p.response;
      if (!r || r.status !== 200 || !r.url) return;
      if (!r.url.includes('tiktok.com/api/search/general/full/')) return;
      const rec = { requestId: p.requestId, url: r.url, body: null, json: null, error: null };
      records.push(rec);
      byReq.set(p.requestId, rec);
    });
    cdp.on('Network.loadingFinished', (p) => {
      const rec = byReq.get(p.requestId);
      if (!rec || rec.body !== null || rec.error) return;
      cdp.send('Network.getResponseBody', { requestId: p.requestId }).then((b) => {
        let body = b.body || '';
        if (b.base64Encoded) body = Buffer.from(body, 'base64').toString('utf8');
        rec.body = body;
        try { rec.json = body ? JSON.parse(body) : null; } catch { rec.json = null; }
      }).catch((e) => { rec.error = e?.message || 'body error'; });
    });
    cdp.on('Network.loadingFailed', (p) => {
      const rec = byReq.get(p.requestId);
      if (rec && rec.body === null && !rec.error) rec.error = p.errorText || 'failed';
    });

    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.setUserAgentOverride', { userAgent: UA, acceptLanguage: 'id-ID,id;q=0.9,en;q=0.8' });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true });
      return r?.result?.value;
    };

    const videoPayload = (rec) => (rec.json && Array.isArray(rec.json.data)
      ? rec.json.data.filter((d) => d && d.type === 1 && d.item && d.item.id)
      : []);
    const successCount = () => records.filter((r) => videoPayload(r).length > 0).length;
    const waitForVideoData = async (timeoutMs) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (successCount() > 0) return true;
        await sleep(350);
      }
      return successCount() > 0;
    };

    const searchUrl = `https://www.tiktok.com/search?q=${encodeURIComponent(query)}`;
    await cdp.send('Page.navigate', { url: searchUrl });

    let got = await waitForVideoData(9000);
    let attempts = 1;
    for (let retry = 0; !got && retry < 3; retry++) {
      attempts++;
      let clicked = false;
      try {
        clicked = await evaluate(`(() => {
          const els = Array.from(document.querySelectorAll('button, [role="button"], div'));
          const b = els.find((x) => /^(coba lagi|try again)$/i.test((x.textContent || '').trim()));
          if (b) { b.click(); return true; }
          return false;
        })()`);
      } catch {}
      if (!clicked) {
        try { await cdp.send('Page.reload', { ignoreCache: false }); } catch { try { await cdp.send('Page.navigate', { url: searchUrl }); } catch {} }
      }
      await sleep(700);
      got = await waitForVideoData(9000);
    }

    if (!got) {
      let page = { title: '', body: '' };
      try {
        page = await evaluate(`(() => ({ title: document.title || '', body: document.body ? document.body.innerText.slice(0, 1500) : '' }))()`);
      } catch {}
      const lower = `${page?.title || ''} ${page?.body || ''}`.toLowerCase();
      if (lower.includes('tarik penggeser') || lower.includes('drag the slider') || lower.includes('puzzle') || lower.includes('captcha') || lower.includes('verifikasi')) {
        throw new UserError('TikTok meminta verifikasi (captcha) untuk pencarian. Coba lagi beberapa saat lagi, atau gunakan pencarian profil.', 502);
      }
      throw new UserError('TikTok tidak mengembalikan hasil pencarian. Coba lagi beberapa saat lagi atau gunakan kata kunci lain.', 502);
    }

    await sleep(900);

    // Scroll to trigger more result pages
    let roundsDone = 0;
    for (let i = 0; i < scrollRounds; i++) {
      const before = successCount();
      await evaluate('window.scrollTo(0, document.body.scrollHeight)');
      const until = Date.now() + 3500;
      while (Date.now() < until && successCount() === before) await sleep(300);
      if (successCount() === before) break;
      roundsDone++;
      await sleep(900);
    }

    // Aggregate results (keep TikTok's relevance order; dedupe)
    const videoById = new Map();
    const userById = new Map();
    for (const rec of records) {
      if (!rec.json || !Array.isArray(rec.json.data)) continue;
      for (const d of rec.json.data) {
        if (!d) continue;
        if (d.type === 1 && d.item && d.item.id) {
          const id = String(d.item.id);
          if (!videoById.has(id)) videoById.set(id, normalizeVideo(d.item, d.item.author?.uniqueId || ''));
        } else if (d.type === 4 && Array.isArray(d.user_list)) {
          for (const u of d.user_list) {
            const ui = u?.user_info;
            if (!ui || !ui.unique_id) continue;
            const uid = String(ui.uid || ui.unique_id);
            if (userById.has(uid)) continue;
            userById.set(uid, {
              id: uid,
              username: ui.unique_id,
              nickname: ui.nickname || ui.unique_id,
              avatar: (ui.avatar_thumb?.url_list || [])[0] || '',
              signature: ui.signature || '',
              verified: !!ui.custom_verify,
              followers: Number(ui.follower_count || 0),
              likes: Number(ui.total_favorited || 0),
              url: `https://www.tiktok.com/@${ui.unique_id}`,
            });
          }
        }
      }
    }

    const videos = [...videoById.values()];
    if (!videos.length) {
      throw new UserError('Tidak ada video yang ditemukan untuk kata kunci tersebut. Coba kata kunci lain.', 404);
    }

    const lastJson = [...records].reverse().find((r) => r.json)?.json || {};
    const page = await evaluate(`(() => ({ url: location.href, title: document.title }))()`);
    return {
      query,
      videos,
      users: [...userById.values()],
      captured_at: new Date().toISOString(),
      meta: {
        pages_loaded: successCount(),
        extra_scroll_rounds: roundsDone,
        attempts,
        has_more: !!lastJson.has_more,
        cursor: lastJson.cursor ?? null,
        final_url: page?.url || searchUrl,
      },
    };
  } finally {
    try { if (cdp) cdp.close(); } catch {}
    await chrome.closeTab(tab.id);
  }
}
