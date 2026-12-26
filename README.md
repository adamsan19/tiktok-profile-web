# TikTok Profile Explorer

Web app lokal untuk **mencari profil TikTok, melihat detail video, dan mengunduh video/cover** — dibangun dengan Node.js + Chrome headless (CDP) dan **tanpa dependensi npm**, tanpa API key, tanpa login.

```
┌─────────────────────┐      ┌──────────────────────────┐      ┌─────────────────────┐
│  Browser (UI)       │ ───▶ │  server.mjs (API lokal)  │ ───▶ │  Chrome headless    │
│  search / detail /  │      │  cache 5 menit + proxy   │      │  CDP → tiktok.com   │
│  download           │ ◀─── │  unduhan + image proxy   │ ◀─── │  /api/post/item_list│
└─────────────────────┘      └──────────────────────────┘      └─────────────────────┘
```

## Fitur

- **Search** — cari berdasarkan username (`@ootdshopnitiw`), nama polos, atau tempel URL profil (`https://www.tiktok.com/@...`).
- **Profil** — avatar, nama, bio, badge (terverifikasi, TT Seller, akun privat), statistik pengikut/mengikuti/total suka/jumlah video, waktu pengambilan data.
- **Daftar video** — grid cover 9:16 dengan durasi, jumlah pemutaran, suka, komentar, waktu relatif, badge "Disematkan"; bisa **filter caption/hashtag** dan **urutkan** (terbaru, pemutaran, suka, komentar terbanyak).
- **Detail video** — preview video (jika codec didukung browser), caption lengkap, hashtag (klik untuk filter), mention, 6 statistik (pemutaran, suka, komentar, bagikan, simpan, repost), ID video, durasi, resolusi, musik, waktu upload WIB.
- **Download** — pilih kualitas/resolusi lalu unduh **video MP4** (default bitrate tertinggi), **cover JPG**, atau **JSON** data video. Bisa juga **salin JSON** ke clipboard.
- **Berbagi link** — URL memakai hash (`#/u/username` atau `#/u/username/v/videoId`) sehingga halaman detail bisa dibuka langsung / di-refresh.
- **Responsif** — nyaman di desktop maupun ponsel.
- **Zero dependency** — hanya butuh Node.js 22+ dan Chrome/Chromium/Edge.

## Menjalankan

Prasyarat:

- **Node.js 22+** (memakai `fetch` dan `WebSocket` bawaan; diuji di Node 26)
- **Google Chrome / Chromium / Microsoft Edge** terpasang (terdeteksi otomatis di Windows/macOS/Linux; bisa di-override lewat `CHROME_PATH`)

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
| `CACHE_TTL_MS` | `300000` (5 menit) | Lama cache data profil sebelum fetch ulang |
| `CHROME_PORT` | `9345` | Port remote debugging Chrome headless internal |
| `CHROME_PATH` | auto | Path lengkap executable Chrome/Chromium/Edge |

Contoh port lain (PowerShell):

```powershell
$env:PORT=8788; node server.mjs
```

## Cara pakai

1. Ketik username atau tempel link profil di kolom pencarian, lalu klik **Cari**. Permintaan pertama biasanya **8–30 detik** (server membuka Chrome headless, memuat profil, dan menggulir untuk mengambil beberapa halaman video — umumnya 60+ video). Permintaan berikutnya untuk profil yang sama memakai cache (instan, ±5 menit).
2. Gunakan kolom **Filter caption / hashtag** dan dropdown urutan untuk menyaring daftar video.
3. Klik cover atau **Detail** untuk membuka detail video: pilih kualitas di bagian **Kualitas video**, lalu klik **Download Video (MP4)**, **Cover**, **JSON**, atau **Salin JSON**.
4. Tombol **⬇ MP4** di kartu video langsung mengunduh kualitas tertinggi. Tombol **↻ Muat ulang data** memaksa ambil data segar (melewati cache).

> Jika video tidak bisa diputar di preview browser, itu karena TikTok mengirim codec HEVC/H.265 yang tidak didukung semua browser. Filenya tetap bisa diunduh (MP4 valid) lalu diputar di player seperti VLC/MPV atau dikonversi dengan ffmpeg.

## API

Semua endpoint `GET`, mengembalikan JSON (kecuali unduhan/file).

| Endpoint | Keterangan |
|---|---|
| `GET /api/health` | Status server, Chrome, jumlah cache |
| `GET /api/profile?username=<u>&force=1` | Cari profil + daftar video (capture via Chrome, cache 5 menit; `force=1` paksa segar) |
| `GET /api/video?username=<u>&id=<videoId>` | Detail satu video (dari cache/capture) |
| `GET /api/download?username=<u>&id=<id>&type=video&q=<index>&inline=1` | Unduh/stream video MP4; `q` = indeks kualitas pada `video.sources` (0 = bitrate tertinggi); `inline=1` untuk preview di browser |
| `GET /api/download?username=<u>&id=<id>&type=cover` | Unduh cover JPG |
| `GET /api/download?username=<u>&id=<id>&type=json` | Unduh data video + profil sebagai JSON |
| `GET /api/image?url=<https-url-tiktokcdn>` | Proxy gambar (avatar/cover) dari host CDN TikTok yang diizinkan |

Contoh:

```powershell
curl.exe "http://127.0.0.1:8787/api/profile?username=ootdshopnitiw"
curl.exe "http://127.0.0.1:8787/api/video?username=ootdshopnitiw&id=7723272660859374854"
curl.exe -o video.mp4 "http://127.0.0.1:8787/api/download?username=ootdshopnitiw&id=7723272660859374854&type=video"
```

Error dikembalikan dalam bentuk `{ "ok": false, "error": "pesan" }` dengan status HTTP yang sesuai (400/404/422/502).

## Struktur proyek

```
tiktok-profile-web/
├── server.mjs          Server HTTP + API + cache + proxy unduhan (zero dependency)
├── lib/
│   └── tiktok.mjs      ChromeManager (launch/tab/stop), klien CDP, captureProfile, normalisasi
├── public/
│   ├── index.html      Halaman UI
│   ├── style.css       Tema gelap responsif
│   └── app.js          Logika frontend (search, filter/sort, modal detail, download)
├── package.json        Metadata + script "npm start"
├── LICENSE             MIT
└── README.md
```

## Cara kerja

1. **Capture** (`lib/tiktok.mjs`) — `ChromeManager` menjalankan Chrome `--headless=new` dengan profil sementara dan port CDP, lalu `captureProfile()` membuka tab baru, memasang user-agent desktop, menavigasi ke `https://www.tiktok.com/@<username>`, dan merekam semua respons `tiktok.com/api/*` lewat `Network.responseReceived`. Setelah `/api/post/item_list/` pertama masuk, halaman digulir 2× untuk memicu halaman video berikutnya. Semua item digabung (dedupe berdasarkan `id`), diurutkan berdasarkan `createTime` (karena video pinned bisa berada di urutan atas), lalu dinormalisasi (profil, statistik, hashtag, musik, daftar sumber video per resolusi/bitrate).
2. **Server** (`server.mjs`) — menyimpan hasil capture di cache memori (5 menit), mengantrekan capture (satu Chrome, satu capture dalam satu waktu; permintaan identik yang bersamaan digabung), dan melayani API di atas.
3. **Unduhan** — URL video TikTok menolak permintaan tanpa header yang tepat, jadi browser tidak bisa mengunduh langsung dari CDN. Tombol download meminta server lokal (`/api/download`), server mengambil file dengan `User-Agent` + `Referer: https://www.tiktok.com/`, mencoba URL dari kualitas terpilih lalu kualitas lain/fallback, dan mengirimkannya sebagai attachment dengan nama file `tiktok_<user>_<videoid>.mp4`. Buffer video disimpan sebentar di memori agar preview + download tidak mengambil dua kali.
4. **Gambar** — avatar dan cover diambil lewat `/api/image?url=...` yang hanya mengizinkan host CDN TikTok (mencegah SSRF) dan menambahkan header yang diperlukan.

## Troubleshooting

- **Permintaan pertama gagal / timeout** — coba lagi; bisa jadi TikTok menampilkan verifikasi keamanan (captcha) atau koneksi lambat. Pastikan Chrome bisa dibuka manual di mesin tersebut.
- **Chrome tidak ditemukan** — set `CHROME_PATH`, contoh `C:\Program Files\Google\Chrome\Application\chrome.exe`.
- **Akun tidak ditemukan / privat / kosong** — server mengembalikan pesan yang jelas; akun privat tidak menampilkan video tanpa login.
- **Video gagal diunduh (HTTP 502)** — URL video/CDN bisa kedaluwarsa atau berubah; klik **Muat ulang data** lalu coba lagi. Jika video adalah postingan foto, tidak ada sumber video (tombol MP4 dinonaktifkan, cover tetap bisa diunduh).
- **Statistik berubah** — angka pemutaran/suka/komentar dan ketersediaan video berubah seiring waktu; data adalah snapshot saat `captured_at`.
- **Port terpakai** — jalankan dengan `PORT` lain (mis. `8788`) atau `CHROME_PORT` lain untuk Chrome internal.
- **Gambar tidak muncul setelah beberapa jam** — URL gambar bertanda tangan TikTok kedaluwarsa; muat ulang data untuk mendapatkan URL baru.

## Catatan

- Gunakan secara bertanggung jawab dan sesuai Ketentuan Layanan TikTok serta hukum yang berlaku. Aplikasi ini hanya mengambil data yang tampil publik tanpa login.
- Server default hanya mendengarkan di `127.0.0.1` (lokal). Jika diubah ke `0.0.0.0`, siapa pun di jaringan bisa memakai Chrome server untuk mengakses TikTok.
- `server.mjs` menyimpan buffer video di memori (maks. 10 entri, TTL 10 menit) dan data profil di memori (TTL 5 menit).

## Lisensi

[MIT](LICENSE) © 2026 adamsan19
