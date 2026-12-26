/* TikTok Profile Explorer — frontend (vanilla JS) */
(() => {
  'use strict';

  const state = {
    mode: 'profile',      // mode aktif di header: 'profile' | 'keyword'
    viewMode: null,       // yang sedang tampil: 'profile' | 'keyword' | null
    username: '',
    keyword: '',
    data: null,           // hasil /api/profile
    search: null,         // hasil /api/search
    loading: false,
    loadingMode: null,
    loadingLabel: '',
    error: null,
    errorMode: null,
    sort: 'newest',
    filter: '',
    cartOnly: false,      // filter khusus video yang punya Keranjang Kuning (TikTok Shop)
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
  const cartItems = (v) => (Array.isArray(v?.product_anchors) ? v.product_anchors : []);
  const hasCart = (v) => cartItems(v).length > 0;
  const cartCount = (videos) => videos.reduce((n, v) => n + (hasCart(v) ? 1 : 0), 0);

  function safeExternalUrl(u) {
    const s = String(u || '').trim();
    return /^https?:\/\//i.test(s) ? s : '';
  }

  function fmtPrice(price, currency) {
    const n = Number(price);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (!currency || currency === 'IDR') return `Rp${fmtFull(n)}`;
    return `${currency} ${fmtFull(n)}`;
  }

  function extractUsername(input) {
    let s = String(input || '').trim();
    if (!s) return '';
    const m = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)/i);
    if (m) return m[1];
    s = s.replace(/^@+/, '').split(/[?#/\s]/)[0];
    return /^[A-Za-z0-9._]{2,24}$/.test(s) ? s : '';
  }

  function normalizeKeywordClient(input) {
    const s = String(input || '').replace(/\s+/g, ' ').trim();
    if (s.length < 2) return '';
    return s.slice(0, 80);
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

  function currentVideos() {
    if (state.viewMode === 'keyword') return state.search?.videos || [];
    if (state.viewMode === 'profile') return state.data?.videos || [];
    return [];
  }

  function currentVideo(id) {
    return currentVideos().find((x) => x.id === String(id));
  }

  function ownerOf(v) {
    if (state.viewMode === 'keyword') return v.author?.username || '';
    return v.author?.username || state.data?.profile?.username || state.username || '';
  }

  function directUrl(v, type, extra = {}) {
    const params = new URLSearchParams({ id: String(v.id), type });
    const owner = ownerOf(v);
    if (owner) params.set('username', owner);
    for (const [k, val] of Object.entries(extra)) {
      if (val !== null && val !== undefined && val !== '') params.set(k, String(val));
    }
    return `/api/download?${params.toString()}`;
  }

  function absoluteUrl(path) {
    return `${location.origin}${path}`;
  }

  // ------------------------------------------------------------ templates: states
  function profileEmptyHtml() {
    return `
      <section class="empty fade-in">
        <div class="empty-badge" aria-hidden="true">🎵</div>
        <h1>Cari profil TikTok, lihat detail, lalu unduh</h1>
        <p class="lead">Masukkan username atau tempel link profil TikTok. Data profil dan video diambil langsung dari TikTok lewat Chrome headless — tanpa API key.</p>
        <div class="steps">
          <div class="step">
            <span class="step-num">1</span>
            <h3>Cari</h3>
            <p>Ketik <b>@username</b> atau tempel URL profil, lalu tekan Cari. Pengambilan pertama bisa 7–20 detik.</p>
          </div>
          <div class="step">
            <span class="step-num">2</span>
            <h3>Detail</h3>
            <p>Klik video untuk melihat caption, hashtag, statistik, musik, resolusi, dan daftar kualitas video.</p>
          </div>
          <div class="step">
            <span class="step-num">3</span>
            <h3>Download</h3>
            <p>Unduh video MP4, ekstrak audio jadi MP3, unduh cover, atau salin datanya sebagai JSON.</p>
          </div>
        </div>
        <div class="examples">
          <span>Contoh profil:</span>
          <button class="chip" type="button" data-action="search-example" data-username="ootdshopnitiw">@ootdshopnitiw</button>
          <button class="chip" type="button" data-action="search-example" data-username="tiktok">@tiktok</button>
          <span style="margin-left:6px">Atau coba</span>
          <button class="chip" type="button" data-action="switch-mode-example" data-mode="keyword">pencarian kata kunci →</button>
        </div>
        <p class="profile-meta" style="justify-content:center;margin-top:22px">Butuh Chrome/Edge + Node.js 22+ · MP3 butuh ffmpeg · tanpa dependensi npm</p>
      </section>`;
  }

  function keywordEmptyHtml() {
    return `
      <section class="empty fade-in">
        <div class="empty-badge" aria-hidden="true">🔎</div>
        <h1>Cari video TikTok dengan kata kunci</h1>
        <p class="lead">Ketik kata kunci untuk mencari video dari seluruh TikTok. Hasil pencarian bisa difilter, diurutkan, dilihat detailnya, lalu diunduh sebagai MP4 atau MP3 — lengkap dengan link download langsung.</p>
        <div class="steps">
          <div class="step">
            <span class="step-num">1</span>
            <h3>Kata kunci</h3>
            <p>Masukkan topik, mis. <b>setelan wanita</b>, <b>kucing lucu</b>, atau <b>resep brownies</b>.</p>
          </div>
          <div class="step">
            <span class="step-num">2</span>
            <h3>Hasil & akun</h3>
            <p>Muncul daftar video sesuai relevansi TikTok plus akun terkait yang bisa langsung dibuka profilnya.</p>
          </div>
          <div class="step">
            <span class="step-num">3</span>
            <h3>Unduh</h3>
            <p>Unduh MP4 (pilih kualitas), MP3 192 kbps hasil ekstraksi audio, cover, atau salin link download langsung.</p>
          </div>
        </div>
        <div class="examples">
          <span>Coba contoh:</span>
          <button class="chip" type="button" data-action="search-keyword-example" data-query="setelan wanita">setelan wanita</button>
          <button class="chip" type="button" data-action="search-keyword-example" data-query="kucing lucu">kucing lucu</button>
          <button class="chip" type="button" data-action="search-keyword-example" data-query="resep brownies">resep brownies</button>
        </div>
        <p class="profile-meta" style="justify-content:center;margin-top:22px">Pencarian pertama biasanya 10–30 detik · hasil di-cache 5 menit · jika TikTok mengirim respons kosong, server mencoba ulang otomatis</p>
      </section>`;
  }

  function loadingHtml() {
    const label = esc(state.loadingLabel || '');
    const isKw = state.loadingMode === 'keyword';
    return `
      <section class="state-card fade-in">
        <div class="spinner" aria-hidden="true"></div>
        <h2>${isKw ? `Mencari video “${label}”` : `Mengambil data @${label}`}<span class="loading-dots"></span></h2>
        <p>${isKw
          ? 'Membuka Chrome headless, memuat halaman pencarian TikTok, dan menunggu hasil video. Jika TikTok mengirim respons kosong, server otomatis mencoba ulang.'
          : 'Membuka Chrome headless, memuat halaman profil, dan menangkap data video dari TikTok.'}</p>
        <p class="hint">Proses ini biasanya ${isKw ? '10–30' : '7–20'} detik untuk permintaan pertama. Jangan tutup halaman ini.</p>
      </section>`;
  }

  function errorHtml(msg, mode) {
    const isKw = mode === 'keyword';
    return `
      <section class="state-card fade-in">
        <div class="error-icon" aria-hidden="true">⚠️</div>
        <h2>${isKw ? 'Pencarian gagal' : 'Gagal mengambil data'}</h2>
        <p>${esc(msg || 'Terjadi kesalahan yang tidak diketahui.')}</p>
        <p class="hint">${isKw
          ? 'Coba lagi beberapa saat lagi atau gunakan kata kunci lain. Jika sering terkena captcha, tunggu sebentar lalu ulangi.'
          : 'Pastikan username benar, koneksi internet stabil, dan Chrome/Edge terpasang. Jika baru saja berhasil, coba muat ulang.'}</p>
        <div class="actions">
          <button class="btn primary" type="button" data-action="retry">Coba lagi</button>
          <button class="btn ghost" type="button" data-action="go-home">Kembali</button>
        </div>
      </section>`;
  }

  // ------------------------------------------------------------ templates: profile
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

    return `
      <section class="profile-card fade-in">
        <div class="avatar-wrap">${avatar}</div>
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

  // ------------------------------------------------------------ templates: keyword search
  function searchHeaderHtml(s) {
    return `
      <section class="search-head fade-in">
        <div class="search-head-icon" aria-hidden="true">🔎</div>
        <div class="search-head-main">
          <div class="search-kicker">Hasil pencarian video</div>
          <h1 class="search-title">“${esc(s.query)}”</h1>
          <p class="profile-meta">
            <span>Diambil ${esc(fmtWIB(s.captured_at))}${s.cached ? ' (dari cache)' : ''}</span>
            <span class="dot">·</span>
            <span>${s.videos.length} video</span>
            ${(s.users || []).length ? `<span class="dot">·</span><span>${s.users.length} akun terkait</span>` : ''}
            <span class="dot">·</span>
            <span>${Number(s.meta?.pages_loaded) || 1} halaman API</span>
            ${Number(s.meta?.attempts) > 1 ? `<span class="dot">·</span><span>${Number(s.meta.attempts) - 1}× coba ulang otomatis</span>` : ''}
          </p>
        </div>
        <div class="profile-actions search-head-actions">
          <button class="btn ghost" type="button" data-action="refresh-search">↻ Muat ulang hasil</button>
        </div>
      </section>`;
  }

  function usersHtml(s) {
    const users = (s.users || []).slice(0, 8);
    if (!users.length) return '';
    return `
      <section class="users-row fade-in">
        <div class="section-label" style="margin-top:0">Akun terkait</div>
        <div class="user-cards">
          ${users.map((u) => `
            <button class="user-card" type="button" data-action="open-profile" data-username="${esc(u.username)}" title="Lihat profil @${esc(u.username)}">
              ${u.avatar
                ? `<img class="user-avatar" src="${esc(imgProxy(u.avatar))}" alt="" loading="lazy" />`
                : `<span class="user-avatar placeholder">${esc((u.nickname || u.username || '?').slice(0, 1).toUpperCase())}</span>`}
              <span class="user-info">
                <span class="user-name">${esc(u.nickname || u.username)}${u.verified ? '<span class="verified-dot" title="Terverifikasi">✓</span>' : ''}</span>
                <span class="user-handle">@${esc(u.username)}</span>
                <span class="user-meta">${esc(fmtCompact(u.followers))} pengikut · ${esc(fmtCompact(u.likes))} suka</span>
              </span>
            </button>`).join('')}
        </div>
      </section>`;
  }

  // ------------------------------------------------------------ templates: grid + footer
  function gridSectionHtml(keyword) {
    const cartTotal = cartCount(currentVideos());
    return `
      <section class="videos-section fade-in">
        <div class="toolbar">
          <h2>${keyword ? 'Video ditemukan' : 'Video'} <span class="count" id="video-count">0</span></h2>
          <div class="toolbar-controls">
            ${cartTotal > 0 ? `<button id="cart-filter" class="cart-toggle ${state.cartOnly ? 'active' : ''}" type="button" aria-pressed="${state.cartOnly ? 'true' : 'false'}" title="Tampilkan hanya video yang punya Keranjang Kuning (produk TikTok Shop)"><span aria-hidden="true">🛒</span> Keranjang kuning <span class="cart-toggle-count">${cartTotal}</span></button>` : ''}
            <input id="filter-input" class="input" type="search" placeholder="Filter caption / hashtag…" value="${esc(state.filter)}" aria-label="Filter video" />
            <select id="sort-select" class="select" aria-label="Urutkan video">
              ${keyword ? `<option value="relevance" ${state.sort === 'relevance' ? 'selected' : ''}>Paling relevan</option>` : ''}
              <option value="newest" ${state.sort === 'newest' ? 'selected' : ''}>Terbaru</option>
              <option value="plays" ${state.sort === 'plays' ? 'selected' : ''}>Pemutaran terbanyak</option>
              <option value="likes" ${state.sort === 'likes' ? 'selected' : ''}>Suka terbanyak</option>
              <option value="comments" ${state.sort === 'comments' ? 'selected' : ''}>Komentar terbanyak</option>
            </select>
          </div>
        </div>
        <div id="video-grid" class="video-grid"></div>
      </section>`;
  }

  function footerNoteHtml() {
    return `
      <p class="footer-note">
        Data diambil langsung dari TikTok melalui Chrome headless. Statistik (pemutaran, suka, komentar) dan ketersediaan video dapat berubah kapan saja — ini snapshot saat pengambilan.
        MP3 diekstrak dari trek audio video menggunakan ffmpeg (192 kbps). Gunakan fitur ini secara bijak dan sesuai ketentuan layanan TikTok.
      </p>`;
  }

  function videoCardHtml(v) {
    const cover = coverUrl(v);
    const canDl = hasVideoSource(v);
    const isKw = state.viewMode === 'keyword';
    const owner = ownerOf(v);
    const pinned = v.is_pinned ? '<span class="badge-pos top-left pink">📌 Disematkan</span>' : '';
    const prods = cartItems(v);
    const cartChip = prods.length
      ? `<span class="cart-cover-chip" title="Keranjang Kuning: ${esc(prods.map((x) => x.title).filter(Boolean).join(' · ') || 'produk TikTok Shop')}">🛒</span>`
      : '';
    const cartBadge = prods.length
      ? `<div class="cart-badge" title="Keranjang Kuning TikTok Shop"><span class="cart-ico" aria-hidden="true">🛒</span><span class="cart-text">${esc(prods[0].title || 'Produk TikTok Shop')}</span>${prods.length > 1 ? `<span class="cart-more">+${prods.length - 1}</span>` : ''}</div>`
      : '';
    return `
      <article class="video-card${prods.length ? ' has-cart' : ''}">
        <button class="cover-btn" type="button" data-action="open-video" data-id="${esc(v.id)}" aria-label="Lihat detail video">
          ${cover ? `<img class="cover" src="${esc(cover)}" alt="" loading="lazy" />` : '<div class="cover placeholder" aria-hidden="true">🎬</div>'}
          ${pinned}
          <span class="badge-pos top-right">${esc(fmtDur(v.duration))}</span>
          <span class="cover-stats">▶ ${esc(fmtCompact(v.stats?.plays))}</span>
          ${cartChip}
        </button>
        <div class="card-body">
          ${isKw && owner ? `<div class="card-author" title="@${esc(owner)}">@${esc(owner)}</div>` : ''}
          ${cartBadge}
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
            ${canDl
              ? `<a class="btn small" href="${esc(directUrl(v, 'audio'))}" download data-action="download-mp3" data-id="${esc(v.id)}" title="Download audio MP3">⬇ MP3</a>`
              : '<button class="btn small" type="button" disabled title="Tidak ada sumber audio">⬇ MP3</button>'}
          </div>
        </div>
      </article>`;
  }

  // ------------------------------------------------------------ rendering
  function updateHeaderMode() {
    document.querySelectorAll('.mode-btn').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    searchInput.placeholder = state.mode === 'keyword'
      ? 'Cari video dengan kata kunci… (mis. setelan wanita)'
      : 'Cari username atau tempel link profil TikTok…';
  }

  function render() {
    updateHeaderMode();
    if (state.loading) { view.innerHTML = loadingHtml(); return; }
    if (state.error) { view.innerHTML = errorHtml(state.error, state.errorMode || state.mode); return; }
    if (state.viewMode === 'profile' && state.data) {
      view.innerHTML = profileHtml(state.data) + gridSectionHtml(false) + footerNoteHtml();
      bindGridControls();
      renderGrid();
      return;
    }
    if (state.viewMode === 'keyword' && state.search) {
      view.innerHTML = searchHeaderHtml(state.search) + usersHtml(state.search) + gridSectionHtml(true) + footerNoteHtml();
      bindGridControls();
      renderGrid();
      return;
    }
    view.innerHTML = state.mode === 'keyword' ? keywordEmptyHtml() : profileEmptyHtml();
  }

  function bindGridControls() {
    const filter = $('#filter-input');
    const sort = $('#sort-select');
    const cartBtn = $('#cart-filter');
    if (filter) filter.addEventListener('input', () => { state.filter = filter.value; renderGrid(); });
    if (sort) sort.addEventListener('change', () => { state.sort = sort.value; renderGrid(); });
    if (cartBtn) cartBtn.addEventListener('click', () => {
      state.cartOnly = !state.cartOnly;
      cartBtn.classList.toggle('active', state.cartOnly);
      cartBtn.setAttribute('aria-pressed', state.cartOnly ? 'true' : 'false');
      renderGrid();
    });
  }

  function getVisibleVideos() {
    const videos = currentVideos();
    const q = state.filter.trim().toLowerCase();
    const isKw = state.viewMode === 'keyword';
    let list = !q ? videos : videos.filter((v) => {
      if ((v.desc || '').toLowerCase().includes(q)) return true;
      if ((v.hashtags || []).some((h) => (`#${h}`).toLowerCase().includes(q))) return true;
      if ((v.product_hashtags || []).some((h) => (`#${h}`).toLowerCase().includes(q))) return true;
      if (cartItems(v).some((p) => String(p.title || '').toLowerCase().includes(q))) return true;
      if (isKw && (`@${v.author?.username || ''}`).toLowerCase().includes(q)) return true;
      return false;
    });
    if (state.cartOnly) list = list.filter(hasCart);
    const sorters = {
      relevance: () => 0,
      newest: (a, b) => b.create_time - a.create_time,
      plays: (a, b) => (b.stats?.plays || 0) - (a.stats?.plays || 0),
      likes: (a, b) => (b.stats?.likes || 0) - (a.stats?.likes || 0),
      comments: (a, b) => (b.stats?.comments || 0) - (a.stats?.comments || 0),
    };
    return list.slice().sort(sorters[state.sort] || sorters.newest);
  }

  function renderGrid() {
    const grid = $('#video-grid');
    if (!grid) return;
    const list = getVisibleVideos();
    const count = $('#video-count');
    if (count) count.textContent = String(list.length);
    if (!list.length) {
      const qLabel = state.filter.trim();
      const msg = qLabel
        ? `Tidak ada video${state.cartOnly ? ' Keranjang Kuning' : ''} yang cocok dengan filter “${esc(state.filter)}”.`
        : (state.cartOnly ? 'Tidak ada video dengan Keranjang Kuning di data ini.' : 'Tidak ada video yang cocok dengan filter.');
      grid.innerHTML = `<div class="grid-empty">${msg}</div>`;
      return;
    }
    grid.innerHTML = list.map(videoCardHtml).join('');
  }

  // ------------------------------------------------------------ modal / detail
  function renderModal(v) {
    const isKw = state.viewMode === 'keyword';
    const p = isKw ? null : (state.data?.profile || null);
    const owner = ownerOf(v) || p?.username || '';
    const s = v.stats || {};
    const sources = Array.isArray(v.sources) ? v.sources : [];
    const canVideo = hasVideoSource(v);
    const cover = coverUrl(v);
    const inlineSrc = directUrl(v, 'video', { inline: 1 });
    const audioHref = directUrl(v, 'audio');
    const mp4BestHref = directUrl(v, 'video', { q: 0 });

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

    const products = cartItems(v);
    const shopHtml = products.length > 0 ? `
      <div class="shop-box">
        <div class="shop-head">
          <span class="shop-ico" aria-hidden="true">🛒</span>
          <span class="shop-heading">Keranjang Kuning</span>
          <span class="shop-sub">TikTok Shop</span>
          <span class="shop-count">${products.length} produk</span>
        </div>
        <div class="shop-list">
          ${products.map((pr) => {
            const href = safeExternalUrl(pr.url);
            const price = fmtPrice(pr.price, pr.currency);
            const meta = [price, pr.category, pr.skus ? `${pr.skus} SKU` : '', pr.id ? `ID ${pr.id}` : ''].filter(Boolean).join(' · ');
            const tag = href ? 'a' : 'div';
            const attrs = href ? ` href="${esc(href)}" target="_blank" rel="noopener noreferrer"` : '';
            return `
              <${tag} class="shop-item"${attrs} title="${href ? 'Buka produk di TikTok Shop' : esc(pr.title || 'Produk TikTok Shop')}">
                ${pr.cover ? `<img class="shop-thumb" src="${esc(imgProxy(pr.cover))}" alt="" loading="lazy" />` : '<span class="shop-thumb placeholder" aria-hidden="true">🛒</span>'}
                <span class="shop-info">
                  <span class="shop-title">${esc(pr.title || 'Produk TikTok Shop')}</span>
                  ${meta ? `<span class="shop-meta">${esc(meta)}</span>` : ''}
                </span>
                ${href ? '<span class="shop-open">Buka ↗</span>' : ''}
              </${tag}>`;
          }).join('')}
        </div>
        <p class="shop-note">Produk dari tautan Keranjang Kuning (TikTok Shop) yang dipasang pembuat video. Harga bisa tidak disertakan TikTok untuk pengunjung yang belum login — cek harga di halaman produk.</p>
      </div>` : '';

    const mediaHtml = canVideo
      ? `<video controls playsinline preload="none" poster="${esc(cover)}" src="${esc(inlineSrc)}"></video>
         <p class="media-note">Jika video tidak bisa diputar di browser (codec HEVC), gunakan tombol Download di samping. MP3 diekstrak dari video ini.</p>`
      : `${cover ? `<img class="cover-fallback" src="${esc(cover)}" alt="Cover video" />` : ''}
         <p class="media-note">Postingan ini tidak memiliki sumber video (kemungkinan foto). Cover tetap bisa diunduh.</p>`;

    const authorHtml = isKw && (owner || v.author?.nickname) ? `
      <div class="detail-author">
        ${v.author?.avatar ? `<img class="detail-author-avatar" src="${esc(imgProxy(v.author.avatar))}" alt="" />` : ''}
        <div class="detail-author-text">
          <div class="detail-author-name">${esc(v.author?.nickname || owner)}${v.author?.verified ? '<span class="verified-dot" title="Terverifikasi">✓</span>' : ''}</div>
          <div class="detail-author-handle">@${esc(owner)}</div>
        </div>
        ${owner ? `<button class="btn small ghost" type="button" data-action="open-profile" data-username="${esc(owner)}">Lihat profil</button>` : ''}
      </div>` : '';

    modalRoot.innerHTML = `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal" role="dialog" aria-modal="true" aria-label="Detail video">
          <button class="modal-close" type="button" data-action="close-modal" aria-label="Tutup">✕</button>
          <div class="modal-media">${mediaHtml}</div>
          <div class="modal-info">
            ${authorHtml}
            <div class="detail-head">
              ${v.is_pinned ? '<span class="badge pink">📌 Disematkan</span>' : ''}
              ${v.is_ad ? '<span class="badge warn">Iklan</span>' : ''}
              ${v.is_aigc ? '<span class="badge">AI generated</span>' : ''}
              ${products.length ? '<span class="badge cart">🛒 Keranjang Kuning</span>' : ''}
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
            ${shopHtml}
            <dl class="spec-list">
              <dt>Video ID</dt><dd>${esc(v.id)}</dd>
              ${v.duration != null ? `<dt>Durasi</dt><dd>${esc(fmtDur(v.duration))} (${esc(v.duration)} detik)</dd>` : ''}
              ${v.width && v.height ? `<dt>Resolusi</dt><dd>${esc(v.width)}×${esc(v.height)}${v.ratio ? ` · kualitas ${esc(v.ratio)}` : ''}</dd>` : ''}
              <dt>Musik</dt><dd>${esc(v.music?.title || '-')}${v.music?.author ? ` — ${esc(v.music.author)}` : ''}${v.music?.original ? ' (suara asli)' : ''}</dd>
              ${v.music?.duration != null ? `<dt>Durasi musik</dt><dd>${esc(fmtDur(v.music.duration))}</dd>` : ''}
              <dt>Author</dt><dd>@${esc(owner || '-')}${v.author?.nickname ? ` (${esc(v.author.nickname)})` : (p?.nickname ? ` (${esc(p.nickname)})` : '')}</dd>
              <dt>URL</dt><dd><a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">${esc(v.url)}</a></dd>
            </dl>
            ${qualityHtml}
            <div class="detail-actions">
              <button class="btn primary" type="button" data-action="download-video" data-id="${esc(v.id)}" data-modal="1" ${canVideo ? '' : 'disabled'}>⬇ Download Video (MP4)</button>
              ${canVideo
                ? `<a class="btn audio" href="${esc(audioHref)}" download data-action="download-mp3" data-id="${esc(v.id)}">🎵 Download MP3 (192 kbps)</a>`
                : '<button class="btn audio" type="button" disabled>🎵 MP3 tidak tersedia</button>'}
              ${cover ? `<button class="btn ghost" type="button" data-action="download-cover" data-id="${esc(v.id)}">🖼 Cover</button>` : ''}
              <button class="btn ghost" type="button" data-action="download-json" data-id="${esc(v.id)}">🧾 JSON</button>
              <button class="btn ghost" type="button" data-action="copy-json" data-id="${esc(v.id)}">📋 Salin JSON</button>
              <a class="btn ghost" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">Buka di TikTok ↗</a>
            </div>
            <div class="link-box">
              <div class="link-box-title">Link download langsung</div>
              <div class="link-row">
                <span class="link-badge audio">MP3</span>
                <input class="link-input" id="mp3-link-input" readonly value="${esc(canVideo ? absoluteUrl(audioHref) : 'Tidak tersedia untuk postingan ini')}" aria-label="Link download MP3" />
                <button class="btn small" type="button" data-action="copy-link" data-target="mp3-link-input" ${canVideo ? '' : 'disabled'}>Salin</button>
              </div>
              <div class="link-row">
                <span class="link-badge video">MP4</span>
                <input class="link-input" id="mp4-link-input" readonly value="${esc(canVideo ? absoluteUrl(mp4BestHref) : 'Tidak tersedia untuk postingan ini')}" aria-label="Link download video MP4" />
                <button class="btn small" type="button" data-action="copy-link" data-target="mp4-link-input" ${canVideo ? '' : 'disabled'}>Salin</button>
              </div>
              <p class="link-hint">Tempel link di browser/IDM untuk mengunduh langsung. Link berlaku selama data video masih tersimpan di server (perkiraan beberapa jam, tergantung masa berlaku URL CDN TikTok).</p>
            </div>
            <p class="detail-note">File diunduh lewat server lokal (URL video TikTok tidak bisa diakses langsung dari browser tanpa referer yang benar). MP3 = audio video dikonversi ke 192 kbps memakai ffmpeg. Kualitas video default adalah bitrate tertinggi yang tersedia.</p>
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
        const checked = list.querySelector('input:checked');
        const mp4Input = $('#mp4-link-input');
        if (mp4Input && checked && canVideo && state.activeId) {
          const vid = currentVideo(state.activeId);
          if (vid) mp4Input.value = absoluteUrl(directUrl(vid, 'video', { q: checked.value }));
        }
      });
    }
  }

  function openDetail(id, { pushHash = true } = {}) {
    const v = currentVideo(id);
    if (!v) { toast('Video tidak ditemukan di data yang sedang tampil.', 'error'); return; }
    state.activeId = v.id;
    renderModal(v);
    document.body.classList.add('modal-open');
    if (pushHash) {
      const base = state.viewMode === 'keyword'
        ? `#/s/${encodeURIComponent(state.keyword)}`
        : `#/u/${encodeURIComponent(state.username)}`;
      const target = `${base}/v/${encodeURIComponent(v.id)}`;
      if (location.hash !== target) location.hash = target;
    }
  }

  function closeModal() {
    state.activeId = null;
    modalRoot.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  function goClose() {
    const base = state.viewMode === 'keyword' && state.keyword
      ? `#/s/${encodeURIComponent(state.keyword)}`
      : (state.username ? `#/u/${encodeURIComponent(state.username)}` : '');
    if (base && location.hash !== base) location.hash = base;
    else closeModal();
  }

  function currentQuality() {
    const checked = modalRoot.querySelector('input[name="quality"]:checked');
    return checked ? checked.value : '0';
  }

  // ------------------------------------------------------------ network actions
  async function downloadFile(url, btn) {
    if (btn && btn.dataset.busy === '1') return;
    const isButton = btn && btn.tagName === 'BUTTON';
    const original = btn ? btn.innerHTML : '';
    if (btn) {
      btn.dataset.busy = '1';
      if (isButton) btn.disabled = true;
      btn.style.pointerEvents = 'none';
      btn.style.opacity = '0.65';
      btn.textContent = 'Mengunduh…';
    }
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
        if (isButton) btn.disabled = false;
        btn.style.pointerEvents = '';
        btn.style.opacity = '';
        btn.innerHTML = original;
      }
    }
  }

  function downloadVideo(id, quality, btn) {
    const v = currentVideo(id);
    if (!v) { toast('Video tidak ditemukan.', 'error'); return; }
    const q = quality !== null && quality !== undefined && quality !== '' ? quality : null;
    return downloadFile(directUrl(v, 'video', q !== null ? { q } : {}), btn);
  }

  function downloadCover(id, btn) {
    const v = currentVideo(id);
    if (!v) return;
    return downloadFile(directUrl(v, 'cover'), btn);
  }

  function downloadJson(id, btn) {
    const v = currentVideo(id);
    if (!v) return;
    return downloadFile(directUrl(v, 'json'), btn);
  }

  async function copyJson(id) {
    const v = currentVideo(id);
    if (!v) return;
    const isKw = state.viewMode === 'keyword';
    const payload = {
      source: {
        origin: isKw ? 'search' : 'profile',
        username: ownerOf(v) || null,
        query: isKw ? state.keyword : null,
      },
      profile: isKw ? null : (state.data?.profile || null),
      video: v,
    };
    const text = JSON.stringify(payload, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      toast('JSON video disalin ke clipboard.', 'success');
    } catch {
      toast('Gagal menyalin (clipboard diblokir browser). Gunakan tombol JSON untuk mengunduh file.', 'error');
    }
  }

  async function copyLink(targetId) {
    const input = document.getElementById(targetId);
    if (!input || input.disabled) return;
    try {
      input.focus();
      input.select();
      input.setSelectionRange(0, input.value.length);
      await navigator.clipboard.writeText(input.value);
      toast('Link download disalin ke clipboard.', 'success');
    } catch {
      try {
        const ok = document.execCommand('copy');
        if (ok) toast('Link download disalin ke clipboard.', 'success');
        else toast('Gagal menyalin otomatis. Salin manual dari kotak link.', 'error');
      } catch {
        toast('Gagal menyalin otomatis. Salin manual dari kotak link.', 'error');
      }
    }
  }

  async function searchProfile(rawInput, { force = false, pushHash = true } = {}) {
    const uname = extractUsername(rawInput);
    if (!uname) {
      toast('Username TikTok tidak valid. Contoh: @ootdshopnitiw atau tempel link profil. Untuk mencari topik, pilih mode "Kata Kunci".', 'error');
      return false;
    }
    const seq = ++searchSeq;
    state.mode = 'profile';
    state.username = uname;
    state.viewMode = 'profile';
    state.loading = true;
    state.loadingMode = 'profile';
    state.loadingLabel = uname;
    state.error = null;
    state.errorMode = null;
    state.data = null;
    state.filter = '';
    state.cartOnly = false;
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
      state.errorMode = 'profile';
      render();
      return false;
    }
  }

  async function searchKeyword(rawInput, { force = false, pushHash = true } = {}) {
    const query = normalizeKeywordClient(rawInput);
    if (!query) {
      toast('Kata kunci minimal 2 karakter. Contoh: setelan wanita, kucing lucu.', 'error');
      return false;
    }
    const seq = ++searchSeq;
    state.mode = 'keyword';
    state.keyword = query;
    state.viewMode = 'keyword';
    state.loading = true;
    state.loadingMode = 'keyword';
    state.loadingLabel = query;
    state.error = null;
    state.errorMode = null;
    state.search = null;
    state.filter = '';
    state.cartOnly = false;
    state.sort = 'relevance';
    state.activeId = null;
    closeModal();
    searchInput.value = query;
    render();
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(query)}${force ? '&force=1' : ''}`);
      let json = null;
      try { json = await res.json(); } catch {}
      if (seq !== searchSeq) return false;
      if (!res.ok || !json || !json.ok) throw new Error(json?.error || `Permintaan gagal (HTTP ${res.status}).`);
      state.search = json;
      state.keyword = json.query;
      state.loading = false;
      render();
      if (pushHash) {
        const target = `#/s/${encodeURIComponent(state.keyword)}`;
        if (location.hash !== target) location.hash = target;
      }
      return true;
    } catch (err) {
      if (seq !== searchSeq) return false;
      state.loading = false;
      state.error = err?.message || 'Terjadi kesalahan.';
      state.errorMode = 'keyword';
      render();
      return false;
    }
  }

  function setMode(mode) {
    if (mode !== 'keyword' && mode !== 'profile') return;
    if (state.mode === mode && state.viewMode === mode) { searchInput.focus(); return; }
    state.mode = mode;
    searchSeq++;
    state.loading = false;
    state.error = null;
    state.errorMode = null;
    state.activeId = null;
    state.filter = '';
    state.cartOnly = false;
    closeModal();
    let hash = '';
    if (mode === 'keyword' && state.search) {
      state.viewMode = 'keyword';
      state.sort = 'relevance';
      hash = `#/s/${encodeURIComponent(state.search.query)}`;
    } else if (mode === 'profile' && state.data) {
      state.viewMode = 'profile';
      state.sort = 'newest';
      hash = `#/u/${encodeURIComponent(state.data.profile.username)}`;
    } else {
      state.viewMode = null;
    }
    history.replaceState(null, '', hash || location.pathname);
    updateHeaderMode();
    render();
    searchInput.focus();
  }

  function applyHash() {
    const h = location.hash.replace(/^#\/?/, '');
    const m = h.match(/^([us])\/([^/]+)(?:\/v\/([^/]+))?$/);
    if (!m) return;
    let term; let vid = null;
    try { term = decodeURIComponent(m[2]); if (m[3]) vid = decodeURIComponent(m[3]); } catch { return; }
    if (m[1] === 'u') {
      if (state.viewMode !== 'profile' || !state.data || state.username.toLowerCase() !== term.toLowerCase()) {
        searchProfile(term, { pushHash: false }).then((ok) => { if (ok && vid) openDetail(vid, { pushHash: false }); });
      } else if (vid) {
        openDetail(vid, { pushHash: false });
      } else if (state.activeId) {
        closeModal();
      }
    } else {
      if (state.viewMode !== 'keyword' || !state.search || state.search.query.toLowerCase() !== term.toLowerCase()) {
        searchKeyword(term, { pushHash: false }).then((ok) => { if (ok && vid) openDetail(vid, { pushHash: false }); });
      } else if (vid) {
        openDetail(vid, { pushHash: false });
      } else if (state.activeId) {
        closeModal();
      }
    }
  }

  // ------------------------------------------------------------ events
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.mode === 'keyword') searchKeyword(searchInput.value);
    else searchProfile(searchInput.value);
  });

  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  const brand = $('#brand-link');
  if (brand) {
    brand.addEventListener('click', (e) => {
      e.preventDefault();
      searchSeq++;
      state.mode = 'profile';
      state.viewMode = null;
      state.data = null;
      state.search = null;
      state.username = '';
      state.keyword = '';
      state.error = null;
      state.errorMode = null;
      state.loading = false;
      state.activeId = null;
      state.filter = '';
      state.cartOnly = false;
      state.sort = 'newest';
      searchInput.value = '';
      closeModal();
      history.replaceState(null, '', location.pathname);
      updateHeaderMode();
      render();
    });
  }

  document.addEventListener('click', async (e) => {
    const input = e.target.closest('.link-input');
    if (input) { input.select(); return; }

    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    if (action === 'close-modal') {
      if (el.classList.contains('modal-backdrop') && e.target !== el) return;
      goClose();
    } else if (action === 'open-video') {
      openDetail(el.dataset.id);
    } else if (action === 'search-example') {
      setMode('profile');
      searchInput.value = el.dataset.username;
      searchProfile(el.dataset.username);
    } else if (action === 'search-keyword-example') {
      setMode('keyword');
      searchInput.value = el.dataset.query;
      searchKeyword(el.dataset.query);
    } else if (action === 'switch-mode-example') {
      setMode(el.dataset.mode);
    } else if (action === 'retry') {
      if ((state.errorMode || state.mode) === 'keyword') searchKeyword(state.keyword || searchInput.value, { force: true });
      else searchProfile(state.username || searchInput.value, { force: true });
    } else if (action === 'go-home') {
      searchSeq++;
      state.viewMode = null;
      state.data = null;
      state.search = null;
      state.loading = false;
      state.error = null;
      state.errorMode = null;
      state.activeId = null;
      closeModal();
      history.replaceState(null, '', location.pathname);
      render();
    } else if (action === 'refresh') {
      searchProfile(state.username, { force: true });
    } else if (action === 'refresh-search') {
      searchKeyword(state.keyword, { force: true });
    } else if (action === 'open-profile') {
      const uname = el.dataset.username;
      closeModal();
      setMode('profile');
      searchInput.value = uname;
      searchProfile(uname);
    } else if (action === 'download-video') {
      const quality = el.dataset.modal === '1' ? currentQuality() : null;
      downloadVideo(el.dataset.id, quality, el);
    } else if (action === 'download-mp3') {
      e.preventDefault();
      const v = currentVideo(el.dataset.id);
      if (!v) return;
      downloadFile(el.getAttribute('href') || directUrl(v, 'audio'), el);
    } else if (action === 'download-cover') {
      downloadCover(el.dataset.id, el);
    } else if (action === 'download-json') {
      downloadJson(el.dataset.id, el);
    } else if (action === 'copy-json') {
      copyJson(el.dataset.id);
    } else if (action === 'copy-link') {
      copyLink(el.dataset.target);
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
