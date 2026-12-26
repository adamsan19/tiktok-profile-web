# TikTok Profile Explorer

Web app lokal untuk **mencari profil atau video TikTok lewat kata kunci, melihat detail video (termasuk Keranjang Kuning/TikTok Shop), dan mengunduh video/MP3/cover** — dibangun dengan Node.js + Chrome headless (CDP) dan **tanpa dependensi npm**, tanpa API key, tanpa login.

```
┌─────────────────────┐      ┌──────────────────────────┐      ┌─────────────────────┐
│  Browser (UI)       │ ───▶ │  server.mjs (API lokal)  │ ───▶ │  Chrome headless    │
│  search / detail /  │      │  cache 5 menit + proxy   │      │  CDP → tiktok.com   │
│  download MP4/MP3   │ ◀─── │  unduhan + ffmpeg + img  │ ◀─── │  /api/post/item_list│
└─────────────────────┘      └──────────────────────────┘      └─────────────────────┘
```

## Fitur

- **Dua mode pencarian** — **Profil** (username `@ootdshopnitiw`, nama polos, atau tempel URL profil) dan **Kata Kunci** (cari video dari seluruh TikTok, mis. `setelan wanita`, `kucing lucu`), lengkap dengan akun terkait yang bisa diklik untuk membuka profilnya.
- **Profil** — avatar, nama, bio, badge (terverifikasi, TT Seller, akun privat), statistik pengikut/mengikuti/total suka/jumlah video, waktu pengambilan data.
- **Daftar video** — grid cover 9:16 dengan durasi, jumlah pemutaran, suka, komentar, waktu relatif, badge "Disematkan"; bisa **filter caption/hashtag/author** dan **urutkan** (paling relevan, terbaru, pemutaran, suka, komentar terbanyak).
- **Detail video** — preview video (jika codec didukung browser), caption lengkap, hashtag (klik untuk filter), mention, 6 statistik (pemutaran, suka, komentar, bagikan, simpan, repost), ID video, durasi, resolusi, musik, waktu upload WIB.
- **Download** — pilih kualitas/resolusi lalu unduh **video MP4** (default bitrate tertinggi), **audio MP3 (192 kbps, hasil ekstraksi ffmpeg)**, **cover JPG**, atau **JSON** data video. Bisa juga **salin JSON** ke clipboard.
- **Keranjang Kuning (TikTok Shop)** — video yang punya anchor produk TikTok Shop diberi ikon 🛒 di pojok cover dan badge judul produk; tombol **🛒 Keranjang kuning (N)** di toolbar menyaring hanya video yang punya produk; modal detail menampilkan kotak **Keranjang Kuning** berisi thumbnail, judul, kategori, jumlah SKU, ID produk, dan tombol **Buka ↗** ke halaman produk (mis. `shop-id.tokopedia.com/pdp/...`). Harga ditampilkan hanya jika TikTok menyertakannya (sering `0` untuk pengunjung tanpa login).
- **Link download langsung** — di detail video ada kotak **Link download langsung** berisi URL MP3 dan MP4 (bisa disalin / ditempel ke browser atau IDM).
- **Berbagi link** — URL memakai hash (`#/u/username`, `#/u/username/v/videoId`, `#/s/kata%20kunci`, `#/s/kata%20kunci/v/videoId`) sehingga halaman detail bisa dibuka langsung / di-refresh.
- **Responsif** — nyaman di desktop maupun ponsel.
- **Zero dependency** — hanya butuh Node.js 22+ dan Chrome/Chromium/Edge; MP3 butuh `ffmpeg`.

## Menjalankan

Prasyarat:

- **Node.js 22+** (memakai `fetch` dan `WebSocket` bawaan; diuji di Node 26)
- **Google Chrome / Chromium / Microsoft Edge** terpasang (terdeteksi otomatis di Windows/macOS/Linux; bisa di-override lewat `CHROME_PATH`)
- **ffmpeg** di PATH (opsional, untuk unduhan MP3 — diuji dengan ffmpeg 9.1 yang punya `libmp3lame`; set `FFMPEG_PATH` jika tidak di PATH)

```powershell
cd C:\Users\adamsan\projects\tiktok-profile-web
node server.mjs
# atau: npm start
```

Buka **http://127.0.0.1:8787** di browser.

Bash / macOS / Linux:

```bash
cd tiktok-profile-web
node server.mjs        # → http://127.0.0.1:8787
```

### Environment variables

| Variabel | Default | Keterangan |
|---|---|---|
| `PORT` | `8787` | Port HTTP web app |
| `HOST` | `127.0.0.1` | Interface bind (`0.0.0.0` untuk akses dari perangkat lain di jaringan lokal) |
| `CACHE_TTL_MS` | `300000` (5 menit) | Lama cache data profil/pencarian sebelum fetch ulang |
| `CHROME_PORT` | `9345` | Port remote debugging Chrome headless internal |
| `CHROME_PATH` | auto | Path lengkap executable Chrome/Chromium/Edge |
| `FFMPEG_PATH` | auto (`ffmpeg`) | Path lengkap executable ffmpeg untuk konversi MP3 |

Contoh port lain (PowerShell):

```powershell
$env:PORT=8788; node server.mjs
```

## Cara pakai

**Mode Profil** (default):

1. Ketik username atau tempel link profil di kolom pencarian, lalu klik **Cari**. Permintaan pertama biasanya **8–30 detik** (server membuka Chrome headless, memuat profil, dan menggulir untuk mengambil beberapa halaman video — umumnya 60+ video). Permintaan berikutnya untuk profil yang sama memakai cache (instan, ±5 menit).
2. Gunakan kolom **Filter caption / hashtag** dan dropdown urutan untuk menyaring daftar video.
3. Klik cover atau **Detail** untuk membuka detail video: pilih kualitas di bagian **Kualitas video**, lalu klik **Download Video (MP4)**, **Download MP3 (192 kbps)**, **Cover**, **JSON**, atau **Salin JSON**.
4. Tombol **⬇ MP4** di kartu video langsung mengunduh kualitas tertinggi, **⬇ MP3** mengunduh audionya. Tombol **↻ Muat ulang data** memaksa ambil data segar (melewati cache).

**Mode Kata Kunci**:

1. Klik tab **Kata Kunci** di header, ketik topik (mis. `setelan wanita`), lalu **Cari**. TikTok kadang membalas permintaan pertama dengan respons kosong; server otomatis klik "Coba lagi"/reload (hingga 3×) sampai hasil muncul — total biasanya 10–30 detik.
2. Hasil tampil sesuai relevansi TikTok, plus kartu **Akun terkait** (klik untuk langsung membuka profilnya). Filter, urutan, dan modal detail bekerja sama seperti mode profil; di modal ada tombol **Lihat profil** untuk pindah ke mode profil.
3. Unduh **MP4**, **MP3** (audio diekstrak ke 192 kbps), cover, JSON, atau salin link download langsung dari kotak **Link download langsung**.

> Jika video tidak bisa diputar di preview browser, itu karena TikTok mengirim codec HEVC/H.265 yang tidak didukung semua browser. Filenya tetap bisa diunduh (MP4 valid) lalu diputar di player seperti VLC/MPV atau dikonversi dengan ffmpeg.
>
> MP3 dibuat server dari trek audio video memakai `ffmpeg -vn -c:a libmp3lame -b:a 192k` (metadata judul/artis diisi dari info musik TikTok). Video tanpa trek audio akan mengembalikan pesan jelas (HTTP 422).

## API

Semua endpoint `GET`, mengembalikan JSON (kecuali unduhan/file).

| Endpoint | Keterangan |
|---|---|
| `GET /api/health` | Status server, Chrome, ffmpeg, jumlah cache |
| `GET /api/profile?username=<u>&force=1` | Cari profil + daftar video (capture via Chrome, cache 5 menit; `force=1` paksa segar) |
| `GET /api/search?q=<kata%20kunci>&force=1` | Cari video berdasarkan kata kunci + akun terkait (cache 5 menit; otomatis retry bila respons TikTok kosong) |
| `GET /api/video?username=<u>&id=<videoId>` | Detail satu video (dari cache/capture) |
| `GET /api/download?username=<u>&id=<id>&type=video&q=<index>&inline=1` | Unduh/stream video MP4; `q` = indeks kualitas pada `video.sources` (0 = bitrate tertinggi); `inline=1` untuk preview di browser |
| `GET /api/download?id=<id>&type=audio&q=<index>` | Unduh audio video sebagai MP3 192 kbps (via ffmpeg) |
| `GET /api/download?username=<u>&id=<id>&type=cover` | Unduh cover JPG |
| `GET /api/download?username=<u>&id=<id>&type=json` | Unduh data video + profil sebagai JSON |
| `GET /api/image?url=<https-url-tiktokcdn>` | Proxy gambar (avatar/cover) dari host CDN TikTok yang diizinkan |

> Untuk video hasil pencarian kata kunci, `username` opsional (boleh diisi username author). Setelah sebuah video pernah muncul di hasil profil/pencarian, `/api/video` dan `/api/download` cukup memakai `id`.
>
> Setiap objek video punya field `product_anchors` (array; kosong bila tidak ada) berisi produk Keranjang Kuning: `{ id, title, cover, url, source, price, currency, skus, category, icon }`. Field ini tersedia dari data anchor TikTok Shop pada `item_list` profil; hasil pencarian kata kunci hanya memuatnya bila TikTok menyertakan anchor pada respons pencarian.

Contoh:

```powershell
curl.exe "http://127.0.0.1:8787/api/profile?username=ootdshopnitiw"
curl.exe "http://127.0.0.1:8787/api/search?q=setelan%20wanita"
curl.exe "http://127.0.0.1:8787/api/video?username=ootdshopnitiw&id=7723272660859374854"
curl.exe -o video.mp4 "http://127.0.0.1:8787/api/download?username=ootdshopnitiw&id=7723272660859374854&type=video"
curl.exe -o audio.mp3 "http://127.0.0.1:8787/api/download?id=7690969072644656405&type=audio"
```

Error dikembalikan dalam bentuk `{ "ok": false, "error": "pesan" }` dengan status HTTP yang sesuai (400/404/422/502).

## Struktur proyek

```
tiktok-profile-web/
├── server.mjs          Server HTTP + API + cache + proxy unduhan (zero dependency)
├── lib/
│   └── tiktok.mjs      ChromeManager (launch/tab/stop), klien CDP, captureProfile, captureSearch, normalisasi
├── public/
│   ├── index.html      Halaman UI
│   ├── style.css       Tema gelap responsif
│   └── app.js          Logika frontend (search profil/kata kunci, filter/sort, modal detail, download MP4/MP3)
├── package.json        Metadata + script "npm start"
├── LICENSE             MIT
└── README.md
```

## Cara kerja

1. **Capture** (`lib/tiktok.mjs`) — `ChromeManager` menjalankan Chrome `--headless=new` dengan profil sementara dan port CDP, lalu `captureProfile()` membuka tab baru, memasang user-agent desktop, menavigasi ke `https://www.tiktok.com/@<username>`, dan merekam semua respons `tiktok.com/api/*` lewat `Network.responseReceived`. Setelah `/api/post/item_list/` pertama masuk, halaman digulir 2× untuk memicu halaman video berikutnya. Semua item digabung (dedupe berdasarkan `id`), diurutkan berdasarkan `createTime` (karena video pinned bisa berada di urutan atas), lalu dinormalisasi (profil, statistik, hashtag, musik, daftar sumber video per resolusi/bitrate, serta `product_anchors` dari `item.anchors` tipe 35 → `extra` JSON ganda → objek produk TikTok Shop; ID produk diambil dari string wrapper agar tidak kehilangan presisi).
2. **Server** (`server.mjs`) — menyimpan hasil capture di cache memori (5 menit), mengantrekan capture (satu Chrome, satu capture dalam satu waktu; permintaan identik yang bersamaan digabung), dan melayani API di atas.
3. **Pencarian kata kunci** — `captureSearch()` membuka `https://www.tiktok.com/search?q=...` dan merekam `GET /api/search/general/full/`. Respons berisi `data[]` dengan `type: 1` (item video) dan `type: 4` (`user_list` akun terkait). Karena TikTok logged-out kadang membalas kosong pada percobaan pertama, server mengklik tombol "Coba lagi"/reload otomatis (maks. 3×) dan menunggu hasil berisi video.
4. **Unduhan** — URL video TikTok menolak permintaan tanpa header yang tepat, jadi browser tidak bisa mengunduh langsung dari CDN. Tombol download meminta server lokal (`/api/download`), server mengambil file dengan `User-Agent` + `Referer: https://www.tiktok.com/`, mencoba URL dari kualitas terpilih lalu kualitas lain/fallback, dan mengirimkannya sebagai attachment dengan nama file `tiktok_<user>_<videoid>.mp4`. Buffer video disimpan sebentar di memori agar preview + download tidak mengambil dua kali. Untuk MP3, buffer video yang sama di-*pipe* ke `ffmpeg` (`-vn -c:a libmp3lame -b:a 192k -f mp3 pipe:1`) dan hasilnya di-cache di memori.
5. **Gambar** — avatar dan cover diambil lewat `/api/image?url=...` yang hanya mengizinkan host CDN TikTok (mencegah SSRF) dan menambahkan header yang diperlukan.

## Troubleshooting

- **Permintaan pertama gagal / timeout** — coba lagi; bisa jadi TikTok menampilkan verifikasi keamanan (captcha) atau koneksi lambat. Pastikan Chrome bisa dibuka manual di mesin tersebut. Untuk mode Kata Kunci, jika captcha muncul, tunggu sebentar lalu klik **Coba lagi**.
- **Hasil kata kunci sedikit / tidak bertambah saat scroll** — TikTok membatasi hasil untuk pengunjung tanpa login dan jumlah halaman yang dimuat bisa bervariasi (umumnya 12–30 video). Coba kata kunci lain atau muat ulang hasil.
- **MP3 gagal (HTTP 503)** — `ffmpeg` tidak ditemukan atau tidak punya encoder `libmp3lame`. Pasang ffmpeg (mis. `winget install Gyan.FFmpeg`) atau set `FFMPEG_PATH`, lalu restart server. Cek kesiapan lewat `GET /api/health` → `ffmpeg.available`.
- **MP3 gagal (HTTP 422)** — video tidak punya trek audio (mis. foto/slideshow tanpa musik); tidak ada yang bisa diekstrak.
- **Chrome tidak ditemukan** — set `CHROME_PATH`, contoh `C:\Program Files\Google\Chrome\Application\chrome.exe`.
- **Akun tidak ditemukan / privat / kosong** — server mengembalikan pesan yang jelas; akun privat tidak menampilkan video tanpa login.
- **Video gagal diunduh (HTTP 502)** — URL video/CDN bisa kedaluwarsa atau berubah; klik **Muat ulang data** lalu coba lagi. Jika video adalah postingan foto, tidak ada sumber video (tombol MP4 dinonaktifkan, cover tetap bisa diunduh).
- **Statistik berubah** — angka pemutaran/suka/komentar dan ketersediaan video berubah seiring waktu; data adalah snapshot saat `captured_at`.
- **Port terpakai** — jalankan dengan `PORT` lain (mis. `8788`) atau `CHROME_PORT` lain untuk Chrome internal.
- **Gambar produk Keranjang Kuning tidak muncul** — thumbnail produk memakai host `*.ibyteimg.com` yang sudah diizinkan di `/api/image`; URL gambar bertanda tangan TikTok bisa kedaluwarsa setelah beberapa jam, jadi muat ulang data.
- **Harga produk tidak tampil / tertulis 0** — untuk pengunjung tanpa login TikTok sering mengirim `price: 0` pada anchor produk; app hanya menampilkan harga jika > 0, dan tombol **Buka ↗** mengarah ke halaman produk untuk melihat harga terkini.
- **Gambar tidak muncul setelah beberapa jam** — URL gambar bertanda tangan TikTok kedaluwarsa; muat ulang data untuk mendapatkan URL baru.

## Catatan

- Gunakan secara bertanggung jawab dan sesuai Ketentuan Layanan TikTok serta hukum yang berlaku. Aplikasi ini hanya mengambil data yang tampil publik tanpa login.
- Server default hanya mendengarkan di `127.0.0.1` (lokal). Jika diubah ke `0.0.0.0`, siapa pun di jaringan bisa memakai Chrome server untuk mengakses TikTok.
- `server.mjs` menyimpan buffer video di memori (maks. 10 entri, TTL 10 menit), buffer MP3 (maks. 6 entri, TTL 10 menit), indeks video (maks. 4.000 ID), serta data profil dan hasil pencarian di memori (TTL 5 menit). Semua cache hilang saat server di-restart.
- Link download langsung (`/api/download?...`) bekerja selama data video masih ada di indeks server; URL CDN TikTok di dalamnya juga bisa kedaluwarsa. Jika gagal, muat ulang data.

## Lisensi

[MIT](LICENSE) © 2026 adamsan19
