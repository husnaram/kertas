<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Logo Kertas" width="96" height="96" />
</p>

<h1 align="center">Kertas</h1>

<p align="center">
  <strong>Aplikasi catatan <em>local-first</em>, cepat, privat, dan lintas platform (Desktop &amp; Android).</strong><br />
  Dibangun native dengan <strong>Tauri v2</strong>, <strong>Rust</strong>, dan <strong>React 19</strong> — tanpa akun wajib, tanpa database tertutup, dan kendali penuh atas file milikmu sendiri.
</p>

<p align="center">
  <img src="docs/banner.jpg" alt="Kertas — Local-First Notes, Typst, Spreadsheet & E2EE Sync" width="100%" />
</p>

---

## Mengapa Kertas?

Semua catatan di **Kertas** tersimpan langsung sebagai file biasa di folder lokal (_vault_) pilihanmu. Tidak ada format terkunci atau server perantara yang membaca datamu. Dalam satu workspace minimalis, kamu bisa menulis catatan Markdown harian, menyusun dokumen Typst lengkap dengan pratinjau PDF real-time, mengolah spreadsheet dengan formula & format Accounting Rupiah, mengekspor catatan apa pun ke PDF, mempublikasikan catatan ke web via S3/Cloudflare R2, hingga menyinkronkan seluruh vault secara terenkripsi _end-to-end_ antar perangkat.

---

## Fitur Unggulan

### 1. Tiga Tipe Catatan Native dalam Satu Workspace

- **Markdown (`.md`) dengan Live Preview**:
  - Editor **CodeMirror 6** dengan pratinjau langsung (_live preview_) untuk heading, daftar tugas (_checklist_), _section folding_, lightbox gambar, dan blok kode multi-bahasa.
  - **Tabel interaktif**: tambah/hapus baris dan kolom serta auto-format langsung dari editor.
  - **YAML Frontmatter / Properti**, **`[[wikilink]]`** dengan autocomplete catatan & heading, serta indeks `#tag`.
  - **Matematika via Typst** (`$...$` dan `$$...$$`): dirender langsung menjadi SVG tajam oleh engine Typst native di backend Rust sehingga otomatis mengikuti tema gelap/terang/Zen.
  - **Diagram Mermaid**: dukungan blok ` ```mermaid ` lengkap dengan mode perbesar diagram.
- **Dokumen Typst (`.typ`) + Live PDF Preview**:
  - Editor Typst native dengan _syntax highlighting_ dan kompilasi real-time ke PDF menggunakan compiler **Typst 0.15** di Rust + **PDF.js**.
  - Mode tampilan fleksibel (**Split**, **Code**, **Preview**), dukungan aset/gambar relatif di dalam vault, dan ekspor PDF instan.
- **Spreadsheet Native (`.sheet.json` & `.csv`)**:
  - Lembar kerja grid bawaan di dalam vault dengan **multi-select sel**, drag-select, resize lebar kolom, **_double-click_ garis batas kolom untuk _auto-fit_ lebar sesuai isi** (mendukung multi-kolom sekaligus), serta undo/redo stack.
  - **Formula interaktif**: mendukung autocomplete daftar formula saat mengetik `=`, pemilihan sel atau blok multi-sel langsung lewat kursor di grid, auto-close tanda kurung saat menekan `Enter`, serta evaluasi fungsi (`SUM`, `AVERAGE`/`AVG`, `COUNT`, `COUNTA`, `MIN`, `MAX`, `ABS`, `ROUND`, `IF`, operator perbandingan & aritmatika `^ * / + -`).
  - **Format Nominal Rupiah (`Rp`) gaya Accounting**: toggle langsung dari toolbar (`Rp` rata kiri, angka rata kanan, `-` untuk nol, kurung `(...)` untuk negatif, tanpa `,00` pada bilangan bulat), copy/paste TSV, serta impor/ekspor `.csv`.

### 2. Ekspor PDF, Cetak Spreadsheet, & Publish to Web

- **Export to PDF untuk Semua Tipe Catatan**:
  - Ekspor catatan **Markdown** (via konversi ke Typst lengkap dengan frontmatter, tabel, checklist, matematika, gambar lokal, dan diagram Mermaid vektor), dokumen **Typst**, maupun **Spreadsheet** langsung menjadi file `.pdf`.
- **Cetak & PDF Spreadsheet Fleksibel**:
  - Pilih area cetak (**Entire Sheet** atau **Selection**), orientasi halaman (**Auto**, **Portrait**, **Landscape**), serta toggle _gridlines_ dan header kolom/baris (`A, B, C` / `1, 2, 3`).
- **Publish to Web (S3 / Cloudflare R2)**:
  - Publikasikan catatan **Markdown** atau **Spreadsheet** ke halaman HTML statis responsif (dilengkapi toggle tema Terang/Gelap, SVG matematika & diagram Mermaid, upload aset lokal otomatis, dan _wikilink_ aktif antar-catatan yang dipublish), serta publikasikan catatan **Typst** langsung sebagai PDF.
  - Atur URL _slug_, salin/buka link langsung dari menu **Share**, perbarui konten sekali klik, atau **Unpublish** kapan saja (status tersimpan rapi di `.kertas/published.json`).

### 3. Mode Vim Native + Custom Insert Escape (`jk` / `kj`)

- Keybinding Vim lengkap bawaan (`@replit/codemirror-vim`) dilengkapi status bar Vim interaktif di bagian bawah editor (disembunyikan otomatis pada catatan spreadsheet agar fokus pada grid & formula).
- Opsi **Insert Mode Escape** di **Settings -> General** saat Vim Mode aktif: pilih **`Esc only`**, **`jk`**, **`kj`**, atau **`jk + kj`** agar keluar dari _insert mode_ jauh lebih cepat.
- Dukungan kustomisasi pintasan papan ketik (_Keymaps_) untuk berbagai aksi aplikasi.

### 4. Sinkronisasi Multi-Device Zero-Knowledge (S3 / R2 & WebDAV)

- **Tanpa server perantara**: sinkronisasi berjalan langsung dari aplikasi ke penyimpanan cloud milikmu via **S3 / Cloudflare R2 / MinIO** atau **WebDAV** (_Auto Sync_ maupun manual _Sync Now_).
- **End-to-End Encryption (E2EE)** sisi klien menggunakan **Argon2id** + **XChaCha20-Poly1305** — penyedia storage hanya melihat blob terenkripsi, atau gunakan mode **Plaintext Mirror** bila ingin file mentah tetap terbaca langsung di storage.
- **QR Code Pairing** terenkripsi (`kertas-pair:v1:`) + PIN untuk menautkan vault antar laptop dan HP Android dalam hitungan detik.

### 5. Local-First, Atomik, dan Aman

- Penulisan catatan dilakukan secara **atomik** melalui file sementara (`tempfile`) sebelum mengganti file target agar catatan tidak rusak bila aplikasi/perangkat mati mendadak.
- Pemindaian vault otomatis menghormati aturan **`.gitignore`**.
- Perlindungan konflik file (_Changed On Disk_), pemulihan draf (_Recovered Edits_), serta protokol media lokal yang dikurung ketat (_scoped_) hanya untuk folder vault yang sedang aktif di jendela tersebut.
- **Offline-first total**: termasuk font UI (**Inter** variable) dan kamus _spellchecker_ (`nspell` **Bahasa Indonesia `id-ID`**, EN-US, & EN-GB + kamus kustom) yang dibundel langsung di dalam aplikasi tanpa permintaan jaringan eksternal.

### 6. Navigasi Cepat & Produktivitas Tinggi

- **Multi-Vault Switcher** dan daftar catatan kolom tengah dengan pratinjau isi, waktu relatif, _pin_ catatan, sinkronisasi scope otomatis saat rename/pindah folder, serta ikon tipe file yang jelas.
- **Quick Search Palette**, **Content Search** (mendukung pencarian **Regex** di backend Rust), **Backlinks**, **Document Outline**, **Tags**, dan **Recent Files**.
- **Tab Bar & Split Pane**: atur ulang tab lewat _drag-and-drop_ atau belah layar (_split view_) untuk membandingkan dua catatan sekaligus.
- **Zen Mode** bebas gangguan beserta statistik penulisan (_Writing Stats_).

### 7. Multi-Window, CLI, dan Tampilan Adaptif

- **Multi-Window**: buka beberapa vault secara terpisah di jendela berbeda (`Ctrl/Cmd+Shift+N`) tanpa menjalankan proses aplikasi ganda (lihat [arsitektur multi-window](docs/multi-window.md)).
- **Dukungan CLI**: buka folder atau file tertentu langsung dari terminal lewat `kertas <path>`.
- **4 Preset Tema + Guard Kontras WCAG AA**: pilih preset **Midnight**, **Default Light**, **Focus Dark**, atau **Paper**, atau sesuaikan warna aksen, latar belakang, teks, dan transparansi jendela OS dengan penjaga keterbacaan minimal kontras `4.5:1`.

### 8. Lintas Platform (Desktop & Android)

- **Desktop (Windows, macOS, Linux)**: siap digunakan sebagai aplikasi desktop native.
- **Android _(masih dalam tahap pengembangan)_**: antarmuka responsif untuk layar sentuh dan workflow build APK otomatis melalui GitHub Actions sudah tersedia untuk kebutuhan testing dan pengembangan lebih lanjut.

---

## Ringkasan Teknologi

| Lapisan             | Teknologi                                                                  |
| ------------------- | -------------------------------------------------------------------------- |
| **Shell & Runtime** | Tauri v2, Rust (2021)                                                      |
| **Frontend UI**     | React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Base UI               |
| **Editor & Format** | CodeMirror 6, `@replit/codemirror-vim`, Mermaid, PDF.js                    |
| **Typst Engine**    | `typst`, `typst-layout`, `typst-pdf`, `typst-svg`, `typst-assets` (`0.15`) |
| **Keamanan & Sync** | `reqwest` (rustls), `argon2`, `chacha20poly1305`, `sha2`, `hmac`           |

---

## Pengembangan Lokal & Build

### Prasyarat

- [Bun](https://bun.sh/)
- [Rust & Cargo](https://www.rust-lang.org/tools/install)
- Dependensi sistem Tauri v2 (di Windows: Microsoft Visual Studio C++ Build Tools & WebView2; di Linux/macOS sesuai panduan [Tauri Prerequisites](https://v2.tauri.app/start/prerequisites/))

### Menjalankan Mode Development

1. Clone repositori ini lalu masuk ke folder proyek:
   ```sh
   git clone https://github.com/husnaram/kertas.git
   cd kertas
   ```
2. Pasang dependensi frontend:
   ```sh
   bun install
   ```
3. Jalankan aplikasi dalam mode pengembangan:
   ```sh
   bun run tauri dev
   ```
   _(Di Windows dengan toolchain MSVC/VS, kamu juga bisa memakai skrip pembantu `.\scripts\tauri-dev.ps1 dev`.)_

### Pengujian & Kualitas Kode

```sh
bun run test
bun run lint
bun run build
bun run format:check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

### Build Produksi Desktop & Android

- **Desktop (Windows / macOS / Linux)**:
  ```sh
  bun run tauri build
  ```
  _(Untuk Windows NSIS installer saja: `bun run tauri build -- --bundles nsis` atau `.\scripts\tauri-dev.ps1 build --bundles nsis`.)_
- **Android APK _(masih dalam tahap pengembangan)_**:
  Repositori ini dilengkapi workflow GitHub Actions di [`.github/workflows/android-apk.yml`](.github/workflows/android-apk.yml) untuk membuild debug APK universal secara otomatis untuk keperluan testing.

---

## Dokumentasi Terkait

- [Desain Multi-Window](docs/multi-window.md)
- [Arsitektur Vault Index](docs/vault-index.md)
- [Panduan Kontribusi](CONTRIBUTING.md)

## Lisensi

Proyek ini dilisensikan di bawah **MIT License** — lihat berkas [LICENSE](LICENSE) untuk detail lengkap.
