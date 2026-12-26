/* TikTok Profile Explorer — frontend (vanilla JS) */
(() => {
  'use strict';

  const state = {
    username: '',
    data: null,
    loading: false,
    error: null,
    sort: 'newest',
    filter: '',
    activeId: null,
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const view = $('#view');
  const modalRoot = $('#modal-root');
  const toastRoot = $('#toast-root');
  const searchForm = $('#search-form');
  const searchInput = $('#search-input');
  let searchSeq = 0;

  // ------------------------------------------------------------ helpers
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const nfCompact = new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 });
  const nfFull = new Intl.NumberFormat('id-ID');
  const fmtCompact = (n) => nfCompact.format(Number(n) || 0);
  const fmtFull = (n) => nfFull.format(Number(n) || 0);

  function fmtDur(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function fmtWIB(iso) {
    if (!iso) return '-';
    try {
      const txt = new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      }).format(new Date(iso));
      return `${txt} WIB`;
    } catch { return String(iso); }
  }

  function relTime(unix) {
    const diff = Math.floor(Date.now() / 1000) - Number(unix || 0);
    if (!Number.isFinite(diff) || diff <= 0) return '';
    if (diff < 60) return `${diff} dtk lalu`;
    if (diff < 3600) return `${Math.floor(diff / 60)} mnt lalu`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu`;
    if (diff < 2592000) return `${Math.floor(diff / 86400)} hari lalu`;
    if (diff < 31536000) return `${Math.floor(diff / 2592000)} bln lalu`;
    return `${Math.floor(diff / 31536000)} thn lalu`;
  }

  function fmtBytes(b) {
    const n = Number(b);
    if (!n || !Number.isFinite(n)) return '';
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }

  const imgProxy = (u) => (u ? `/api/image?url=${encodeURIComponent(u)}` : '');
  const coverUrl = (v) => imgProxy(v.cover || v.dynamic_cover || '');
  const hasVideoSource = (v) => (Array.isArray(v.sources) && v.sources.length > 0) || (Array.isArray(v.fallback_urls) && v.fallback_urls.length > 0);

  function extractUsername(input) {
    let s = String(input || '').trim();
    if (!s) return '';
    const m = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)/i);
    if (m) return m[1];
    s = s.replace(/^@+/, '').split(/[?#/\s]/)[0];
    return /^[A-Za-z0-9._]{2,24}$/.test(s) ? s : '';
  }

  function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    toastRoot.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 300);
    }, 3800);
  }

  // ------------------------------------------------------------ templates
  function emptyHtml() {
    return `
      <section class="empty fade-in">
        <div class="empty-badge" aria-hidden="true">🎵</div>
        <h1>Cari profil TikTok, lihat detail, lalu unduh</h1>
        <p class="lead">Masukkan username atau tempel link profil TikTok. Data profil dan video diambil langsung dari TikTok lewat Chrome headless — tanpa API key.</p>
        <div class="steps">
          <div class="step">
            <span class="step-num">1</span>
            <h3>Cari</h3>
            <p>Ketik <b>@username</b> atau tempel URL profil, lalu tekan Cari. Pengambilan pertama bisa 10–30 detik.</p>
          </div>
          <div class="step">
            <span class="step-num">2</span>
            <h3>Detail</h3>
            <p>Klik video untuk melihat caption, hashtag, statistik, musik, resolusi, dan daftar kualitas video.</p>
          </div>
          <div class="step">
            <span class="step-num">3</span>
            <h3>Download</h3>
            <p>Unduh video MP4 (pilih kualitas) beserta cover, atau salin datanya sebagai JSON.</p>
          </div>
        </div>
        <div class="examples">
          <span>Coba contoh:</span>
          <button class="chip" type="button" data-action="search-example" data-username="ootdshopnitiw">@ootdshopnitiw</button>
          <button class="chip" type="button" data-action="search-example" data-username="tiktok">@tiktok</button>
        </div>
        <p class="profile-meta" style="justify-content:center;margin-top:22px">Butuh Chrome/Edge terpasang di mesin server · Node.js 22+ · tanpa dependensi npm</p>
      </section>`;
  }

  function loadingHtml() {
    return `
      <section class="state-card fade-in">
        <div class="spinner" aria-hidden="true"></div>
        <h2>Mengambil data @${esc(state.username || '')}<span class="loading-dots"></span></h2>
        <p>Membuka Chrome headless, memuat halaman profil, dan menangkap data video dari TikTok.</p>
        <p class="hint">Proses ini biasanya 10–30 detik untuk permintaan pertama. Jangan tutup halaman ini.</p>
      </section>`;
  }

  function errorHtml(msg) {
    return `
      <section class="state-card fade-in">
        <div class="error-icon" aria-hidden="true">⚠️</div>
        <h2>Gagal mengambil data</h2>
        <p>${esc(msg || 'Terjadi kesalahan yang tidak diketahui.')}</p>
        <p class="hint">Pastikan username benar, koneksi internet stabil, dan Chrome/Edge terpasang. Jika baru saja berhasil, coba muat ulang.</p>
        <div class="actions">
          <button class="btn primary" type="button" data-action="retry">Coba lagi</button>
          <button class="btn ghost" type="button" data-action="go-home">Kembali</button>
        </div>
      </section>`;
  }

  function profileHtml(data) {
    const p = data.profile || {};
    const s = p.stats || {};
    const videos = data.videos || [];
    const stats = [
      ['Pengikut', s.followers],
      ['Mengikuti', s.following],
      ['Total suka', s.likes],
      ['Video', s.videos],
    ];
    const badges = [
      p.verified ? '<span class="badge verified">✓ Terverifikasi</span>' : '',
      p.tt_seller ? '<span class="badge pink">TT Seller</span>' : '',
      p.private_account ? '<span class="badge warn">Akun privat</span>' : '',
    ].join('');
    const avatar = p.avatar
      ? `<img class="avatar" src="${esc(imgProxy(p.avatar))}" alt="Avatar @${esc(p.username)}" />`
      : `<div class="avatar placeholder">${esc((p.nickname || p.username || '?').slice(0, 1).toUpperCase())}</div>`;
    const initial = p.avatar ? '' : '';

    return `
      <section class="profile-card fade-in">
        <div class="avatar-wrap">${avatar}${initial}</div>
        <div class="profile-main">
          <div class="profile-head">
            <h1 class="profile-name">${esc(p.nickname || p.username)}</h1>
            <span class="profile-username">@${esc(p.username)}</span>
            ${badges}
          </div>
          <p class="bio">${esc(p.signature || '')}</p>
          <div class="stat-grid">
            ${stats.map(([lbl, val]) => `
              <div class="stat" title="${fmtFull(val)}">
                <div class="num">${esc(fmtCompact(val))}</div>
                <div class="lbl">${lbl}</div>
              </div>`).join('')}
          </div>
          <div class="profile-actions">
            <a class="btn ghost" href="${esc(p.url || '#')}" target="_blank" rel="noopener noreferrer">Buka di TikTok ↗</a>
            <button class="btn ghost" type="button" data-action="refresh">↻ Muat ulang data</button>
          </div>
          <p class="profile-meta">
            <span>Diambil ${esc(fmtWIB(data.captured_at))}${data.cached ? ' (dari cache)' : ''}</span>
            <span class="dot">·</span>
            <span>${videos.length} video</span>
            <span class="dot">·</span>
            <span>${Number(data.meta?.pages_loaded) || 1} halaman API</span>
            ${p.region ? `<span class="dot">·</span><span>Region: ${esc(p.region)}</span>` : ''}
          </p>
        </div>
      </section>`;
  }

  function gridSectionHtml() {
    return `
      <section class="videos-section fade-in">
        <div class="toolbar">
          <h2>Video <span class="count" id="video-count">0</span></h2>
          <div class="toolbar-controls">
            <input id="filter-input" class="input" type="search" placeholder="Filter caption / hashtag…" value="${esc(state.filter)}" aria-label="Filter video" />
            <select id="sort-select" class="select" aria-label="Urutkan video">
              <option value="newest" ${state.sort === 'newest' ? 'selected' : ''}>Terbaru</option>
              <option value="plays" ${state.sort === 'plays' ? 'selected' : ''}>Pemutaran terbanyak</option>
              <option value="likes" ${state.sort === 'likes' ? 'selected' : ''}>Suka terbanyak</option>
              <option value="comments" ${state.sort === 'comments' ? 'selected' : ''}>Komentar terbanyak</option>
            </select>
          </div>
        </div>
        <div id="video-grid" class="video-grid"></div>
      </section>
      <p class="footer-note">
        Data diambil langsung dari halaman TikTok melalui Chrome headless. Statistik (pemutaran, suka, komentar) dan stok video dapat berubah kapan saja — ini adalah snapshot saat waktu pengambilan.
        Gunakan fitur ini secara bijak dan sesuai ketentuan layanan TikTok.
      </p>`;
  }

  function videoCardHtml(v) {
    const cover = coverUrl(v);
    const canDl = hasVideoSource(v);
    const pinned = v.is_pinned ? '<span class="badge-pos top-left pink">📌 Disematkan</span>' : '';
    return `
      <article class="video-card">
        <button class="cover-btn" type="button" data-action="open-video" data-id="${esc(v.id)}" aria-label="Lihat detail video">
          ${cover ? `<img class="cover" src="${esc(cover)}" alt="" loading="lazy" />` : '<div class="cover placeholder" aria-hidden="true">🎬</div>'}
          ${pinned}
          <span class="badge-pos top-right">${esc(fmtDur(v.duration))}</span>
          <span class="cover-stats">▶ ${esc(fmtCompact(v.stats?.plays))}</span>
        </button>
        <div class="card-body">
          <p class="caption" title="${esc(v.desc)}">${esc(v.desc || '(tanpa caption)')}</p>
          <div class="card-meta">
            <span title="${fmtFull(v.stats?.plays)} pemutaran">▶ ${esc(fmtCompact(v.stats?.plays))}</span>
            <span title="${fmtFull(v.stats?.likes)} suka">♥ ${esc(fmtCompact(v.stats?.likes))}</span>
            <span title="${fmtFull(v.stats?.comments)} komentar">💬 ${esc(fmtCompact(v.stats?.comments))}</span>
            <span class="card-time" title="${esc(fmtWIB(v.create_time_wib))}">${esc(relTime(v.create_time))}</span>
          </div>
          <div class="card-actions">
            <button class="btn small" type="button" data-action="open-video" data-id="${esc(v.id)}">Detail</button>
            <button class="btn small primary" type="button" data-action="download-video" data-id="${esc(v.id)}" ${canDl ? '' : 'disabled title="Tidak ada sumber video"'}>⬇ MP4</button>
          </div>
        </div>
      </article>`;
  }

  // ------------------------------------------------------------ rendering
  function render() {
    if (state.loading) { view.innerHTML = loadingHtml(); return; }
    if (state.error) { view.innerHTML = errorHtml(state.error); return; }
    if (!state.data) { view.innerHTML = emptyHtml(); return; }
    view.innerHTML = profileHtml(state.data) + gridSectionHtml();
    bindGridControls();
    renderGrid();
  }

  function bindGridControls() {
    const filter = $('#filter-input');
    const sort = $('#sort-select');
    if (filter) filter.addEventListener('input', () => { state.filter = filter.value; renderGrid(); });
    if (sort) sort.addEventListener('change', () => { state.sort = sort.value; renderGrid(); });
  }

  function getVisibleVideos() {
    const videos = state.data?.videos || [];
    const q = state.filter.trim().toLowerCase();
    const filtered = !q ? videos : videos.filter((v) => {
      if ((v.desc || '').toLowerCase().includes(q)) return true;
      if ((v.hashtags || []).some((h) => (`#${h}`).toLowerCase().includes(q))) return true;
      if ((v.product_hashtags || []).some((h) => (`#${h}`).toLowerCase().includes(q))) return true;
      return false;
    });
    const sorters = {
      newest: (a, b) => b.create_time - a.create_time,
      plays: (a, b) => (b.stats?.plays || 0) - (a.stats?.plays || 0),
      likes: (a, b) => (b.stats?.likes || 0) - (a.stats?.likes || 0),
      comments: (a, b) => (b.stats?.comments || 0) - (a.stats?.comments || 0),
    };
    return filtered.slice().sort(sorters[state.sort] || sorters.newest);
  }

  function renderGrid() {
    const grid = $('#video-grid');
    if (!grid) return;
    const list = getVisibleVideos();
    const count = $('#video-count');
    if (count) count.textContent = String(list.length);
    if (!list.length) {
      grid.innerHTML = `<div class="grid-empty">Tidak ada video yang cocok dengan filter “${esc(state.filter)}”.</div>`;
      return;
    }
    grid.innerHTML = list.map(videoCardHtml).join('');
  }

  // ------------------------------------------------------------ modal / detail
  function renderModal(v) {
    const p = state.data?.profile || {};
    const s = v.stats || {};
    const sources = Array.isArray(v.sources) ? v.sources : [];
    const canVideo = hasVideoSource(v);
    const cover = coverUrl(v);
    const tags = (v.hashtags || []).map((h) => `<button class="tag" type="button" data-action="filter-tag" data-tag="${esc(h)}">#${esc(h)}</button>`).join('');
    const productTags = (v.product_hashtags || []).map((h) => `<span class="tag static">#${esc(h)}</span>`).join('');
    const mentions = (v.mentions || []).map((m) => `<span class="tag mention">@${esc(m)}</span>`).join('');

    const stats = [
      ['Pemutaran', s.plays], ['Suka', s.likes], ['Komentar', s.comments],
      ['Bagikan', s.shares], ['Simpan', s.saves], ['Repost', s.reposts],
    ];

    const qualityHtml = sources.length > 0 ? `
      <div class="section-label">Kualitas video</div>
      <div class="quality-list" id="quality-list">
        ${sources.map((src, i) => {
          const meta = [
            src.width && src.height ? `${src.width}×${src.height}` : '',
            src.bitrate ? `${Math.round(Number(src.bitrate) / 1000)} kbps` : '',
            src.size ? fmtBytes(src.size) : '',
          ].filter(Boolean).join(' · ');
          return `
            <label class="quality-option ${i === 0 ? 'selected' : ''}">
              <input type="radio" name="quality" value="${i}" ${i === 0 ? 'checked' : ''} />
              <span class="q-gear">${esc(src.gear || `Sumber ${i + 1}`)}</span>
              <span class="q-meta">${esc(meta || 'kualitas video')}</span>
            </label>`;
        }).join('')}
      </div>` : '';

    const mediaHtml = canVideo
      ? `<video controls playsinline preload="none" poster="${esc(cover)}" src="/api/download?username=${encodeURIComponent(state.username)}&id=${encodeURIComponent(v.id)}&type=video&inline=1"></video>
         <p class="media-note">Jika video tidak bisa diputar di browser (codec HEVC), gunakan tombol Download di samping.</p>`
      : `${cover ? `<img class="cover-fallback" src="${esc(cover)}" alt="Cover video" />` : ''}
         <p class="media-note">Postingan ini tidak memiliki sumber video (kemungkinan foto). Cover tetap bisa diunduh.</p>`;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-label="Detail video">
          <button class="modal-close" type="button" data-action="close-modal" aria-label="Tutup">✕</button>
          <div class="modal-media">${mediaHtml}</div>
          <div class="modal-info">
            <div class="detail-head">
              ${v.is_pinned ? '<span class="badge pink">📌 Disematkan</span>' : ''}
              ${v.is_ad ? '<span class="badge warn">Iklan</span>' : ''}
              ${v.is_aigc ? '<span class="badge">AI generated</span>' : ''}
              <span class="detail-time">${esc(fmtWIB(v.create_time_wib))}${relTime(v.create_time) ? ` <span class="rel">· ${esc(relTime(v.create_time))}</span>` : ''}</span>
            </div>
            <p class="detail-caption">${esc(v.desc || '(tanpa caption)')}</p>
            ${(tags || productTags || mentions) ? `<div class="tag-row">${tags}${productTags}${mentions}</div>` : ''}
            <div class="detail-stats">
              ${stats.map(([lbl, val]) => `
                <div class="dstat" title="${fmtFull(val)}">
                  <div class="n">${esc(fmtCompact(val))}</div>
                  <div class="l">${lbl}</div>
                </div>`).join('')}
            </div>
            <dl class="spec-list">
              <dt>Video ID</dt><dd>${esc(v.id)}</dd>
              ${v.duration != null ? `<dt>Durasi</dt><dd>${esc(fmtDur(v.duration))} (${esc(v.duration)} detik)</dd>` : ''}
              ${v.width && v.height ? `<dt>Resolusi</dt><dd>${esc(v.width)}×${esc(v.height)}${v.ratio ? ` · kualitas ${esc(v.ratio)}` : ''}</dd>` : ''}
              <dt>Musik</dt><dd>${esc(v.music?.title || '-')}${v.music?.author ? ` — ${esc(v.music.author)}` : ''}${v.music?.original ? ' (suara asli)' : ''}</dd>
              ${v.music?.duration != null ? `<dt>Durasi musik</dt><dd>${esc(fmtDur(v.music.duration))}</dd>` : ''}
              <dt>Author</dt><dd>@${esc(p.username || '')}${p.nickname ? ` (${esc(p.nickname)})` : ''}</dd>
              <dt>URL</dt><dd><a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">${esc(v.url)}</a></dd>
            </dl>
            ${qualityHtml}
            <div class="detail-actions">
              <button class="btn primary" type="button" data-action="download-video" data-id="${esc(v.id)}" data-modal="1" ${canVideo ? '' : 'disabled'}>⬇ Download Video (MP4)</button>
              ${cover ? `<button class="btn ghost" type="button" data-action="download-cover" data-id="${esc(v.id)}">🖼 Cover</button>` : ''}
              <button class="btn ghost" type="button" data-action="download-json" data-id="${esc(v.id)}">🧾 JSON</button>
              <button class="btn ghost" type="button" data-action="copy-json" data-id="${esc(v.id)}">📋 Salin JSON</button>
              <a class="btn ghost" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Buka di TikTok ↗</a>
            </div>
            <p class="detail-note">File diunduh lewat server lokal (URL video TikTok tidak bisa diakses langsung dari browser tanpa referer yang benar). Kualitas default adalah bitrate tertinggi yang tersedia.</p>
          </div>
        </div>
      </div>`;

    const list = $('#quality-list');
    if (list) {
      list.addEventListener('change', () => {
        list.querySelectorAll('.quality-option').forEach((opt) => {
          const input = opt.querySelector('input');
          opt.classList.toggle('selected', !!input?.checked);
        });
      });
    }
  }

  function openDetail(id, { pushHash = true } = {}) {
    const v = state.data?.videos?.find((x) => x.id === String(id));
    if (!v) { toast('Video tidak ditemukan di data profil.', 'error'); return; }
    state.activeId = v.id;
    renderModal(v);
    document.body.classList.add('modal-open');
    if (pushHash) {
      const target = `#/u/${encodeURIComponent(state.username)}/v/${encodeURIComponent(v.id)}`;
      if (location.hash !== target) location.hash = target;
    }
  }

  function closeModal() {
    state.activeId = null;
    modalRoot.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  function goClose() {
    if (state.username) {
      const target = `#/u/${encodeURIComponent(state.username)}`;
      if (location.hash === target) closeModal(); else location.hash = target;
    } else {
      closeModal();
    }
  }

  function currentQuality() {
    const checked = modalRoot.querySelector('input[name="quality"]:checked');
    return checked ? checked.value : '0';
  }

  // ------------------------------------------------------------ network actions
  async function downloadFile(url, btn) {
    if (btn && btn.dataset.busy === '1') return;
    const original = btn ? btn.innerHTML : '';
    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; btn.textContent = 'Mengunduh…'; }
    try {
      const res = await fetch(url);
      if (!res.ok) {
        let msg = `Gagal mengunduh (HTTP ${res.status}).`;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch {}
        throw new Error(msg);
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const m = cd.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
      const name = m ? decodeURIComponent(m[1].replace(/"/g, '')) : 'tiktok_download';
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 30000);
      toast(`Berhasil mengunduh ${name} (${fmtBytes(blob.size)})`, 'success');
    } catch (err) {
      toast(err?.message || 'Gagal mengunduh file.', 'error');
    } finally {
      if (btn) {
        btn.dataset.busy = '';
        btn.disabled = false;
        btn.innerHTML = original;
      }
    }
  }

  function downloadVideo(id, quality, btn) {
    const params = new URLSearchParams({ username: state.username, id: String(id), type: 'video' });
    if (quality !== null && quality !== undefined && quality !== '') params.set('q', String(quality));
    return downloadFile(`/api/download?${params.toString()}`, btn);
  }

  async function copyJson(id, btn) {
    const v = state.data?.videos?.find((x) => x.id === String(id));
    if (!v) return;
    const text = JSON.stringify({ profile: state.data.profile, video: v, captured_at: state.data.captured_at }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      toast('JSON video disalin ke clipboard.', 'success');
    } catch {
      toast('Gagal menyalin (clipboard diblokir browser). Gunakan tombol JSON untuk mengunduh file.', 'error');
    }
  }

  async function search(rawInput, { force = false, pushHash = true } = {}) {
    const uname = extractUsername(rawInput);
    if (!uname) {
      toast('Username TikTok tidak valid. Contoh: @ootdshopnitiw atau tempel link profil.', 'error');
      return false;
    }
    const seq = ++searchSeq;
    state.username = uname;
    state.loading = true;
    state.error = null;
    state.data = null;
    state.filter = '';
    state.sort = 'newest';
    state.activeId = null;
    closeModal();
    searchInput.value = uname;
    render();
    try {
      const res = await fetch(`/api/profile?username=${encodeURIComponent(uname)}${force ? '&force=1' : ''}`);
      let json = null;
      try { json = await res.json(); } catch {}
      if (seq !== searchSeq) return false;
      if (!res.ok || !json || !json.ok) throw new Error(json?.error || `Permintaan gagal (HTTP ${res.status}).`);
      state.data = json;
      state.username = json.profile.username;
      state.loading = false;
      render();
      if (pushHash) {
        const target = `#/u/${encodeURIComponent(state.username)}`;
        if (location.hash !== target) location.hash = target;
      }
      return true;
    } catch (err) {
      if (seq !== searchSeq) return false;
      state.loading = false;
      state.error = err?.message || 'Terjadi kesalahan.';
      render();
      return false;
    }
  }

  function applyHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const m = h.match(/^u\/([^/]+)(?:\/v\/([^/]+))?/);
    if (!m) return;
    const uname = decodeURIComponent(m[1]);
    const vid = m[2] ? decodeURIComponent(m[2]) : null;
    if (!state.data || state.username.toLowerCase() !== uname.toLowerCase()) {
      search(uname, { pushHash: false }).then((ok) => { if (ok && vid) openDetail(vid, { pushHash: false }); });
    } else if (vid) {
      openDetail(vid, { pushHash: false });
    } else if (state.activeId) {
      closeModal();
    }
  }

  // ------------------------------------------------------------ events
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    search(searchInput.value);
  });

  const brand = $('#brand-link');
  if (brand) {
    brand.addEventListener('click', (e) => {
      e.preventDefault();
      state.data = null; state.error = null; state.loading = false; state.username = ''; state.activeId = null; state.filter = '';
      searchSeq++;
      closeModal();
      if (location.hash) history.replaceState(null, '', location.pathname);
      render();
    });
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    if (action === 'close-modal') {
      if (el.classList.contains('modal-backdrop') && e.target !== el) return;
      goClose();
    } else if (action === 'open-video') {
      openDetail(el.dataset.id);
    } else if (action === 'search-example') {
      searchInput.value = el.dataset.username;
      search(el.dataset.username);
    } else if (action === 'retry') {
      search(state.username || searchInput.value, { force: true });
    } else if (action === 'go-home') {
      state.data = null; state.error = null; state.loading = false; state.username = ''; state.activeId = null;
      searchSeq++;
      closeModal();
      if (location.hash) history.replaceState(null, '', location.pathname);
      render();
    } else if (action === 'refresh') {
      search(state.username, { force: true });
    } else if (action === 'download-video') {
      const quality = el.dataset.modal === '1' ? currentQuality() : null;
      downloadVideo(el.dataset.id, quality, el);
    } else if (action === 'download-cover') {
      downloadFile(`/api/download?username=${encodeURIComponent(state.username)}&id=${encodeURIComponent(el.dataset.id)}&type=cover`, el);
    } else if (action === 'download-json') {
      downloadFile(`/api/download?username=${encodeURIComponent(state.username)}&id=${encodeURIComponent(el.dataset.id)}&type=json`, el);
    } else if (action === 'copy-json') {
      copyJson(el.dataset.id, el);
    } else if (action === 'filter-tag') {
      state.filter = `#${el.dataset.tag}`;
      const fi = $('#filter-input');
      if (fi) fi.value = state.filter;
      renderGrid();
      goClose();
      const grid = $('#video-grid');
      if (grid) grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.activeId) goClose();
  });

  window.addEventListener('hashchange', applyHash);
  window.addEventListener('popstate', applyHash);

  // ------------------------------------------------------------ boot
  render();
  if (location.hash) applyHash();
})();
