# CamScan Clone

Pemindai dokumen ringan di browser, terinspirasi CamScanner. Foto dokumen,
atur keempat sudutnya, aplikasi akan meratakan gambar (koreksi perspektif),
membersihkannya dengan filter scan, lalu mengekspor semuanya jadi satu PDF.

Semua berjalan lokal di komputer kamu. Tanpa cloud, tanpa upload, tanpa
dependency eksternal - cukup standard library Python dan HTML/CSS/JS biasa.

## Fitur

- Tambah halaman dari file gambar, scan kamera langsung, drag & drop, atau paste clipboard
- Deteksi tepi dokumen otomatis dengan [OpenCV.js](https://docs.opencv.org/) + [jscanify](https://github.com/ColonelParrot/jscanify)
- OCR teks dengan [Tesseract.js](https://github.com/naptha/tesseract.js) (Bahasa Indonesia + Inggris, bisa dipilih), lengkap dengan progress, salin ke clipboard, ekspor TXT dan DOCX asli
- Zoom & geser canvas (scroll, tombol, drag) dengan tombol reset ke ukuran layar
- Duplikat halaman, mode gelap (tersimpan di browser), filter dan urutan per halaman
- Data bahasa OCR diunduh sekali dari CDN Tesseract saat pertama dipakai (sisa aplikasi tetap offline)
- Crop empat sudut dengan koreksi perspektif langsung (homografi penuh, sampling bilinear)
- Filter scan: Asli, Magic (white balance otomatis), Grayscale, Hitam/Putih (threshold Otsu), Perjelas (sharpen)
- Hapus bayangan (perataan pencahayaan)
- Slider kecerahan dan kontras
- Putar halaman, ubah urutan, hapus
- Ekspor PDF multi-halaman (A4) atau halaman aktif sebagai JPG; ekspor semua halaman sekaligus sebagai ZIP berisi JPG
- Cetak dokumen hasil scan langsung (stylesheet cetak A4)
- Overlay kotak teks OCR di pratinjau, undo/redo, dan shortcut keyboard (Ctrl+Z/Y/O/E/P, Delete, +/−, F, V, 1–5)
- Layout responsif, jalan di browser desktop maupun HP
- UI berbahasa Indonesia

## Kebutuhan

- Python 3.8+ (hanya untuk server statis lokal)
- Browser modern (Chrome, Edge, Firefox, Safari)

Tidak perlu install package pip apa pun.

## Cara pakai

Klik dua kali `Start-CamScanner.bat`, atau:

```sh
py server.py
```

Lalu buka <http://127.0.0.1:8710/> (browser terbuka otomatis).

Opsi:

```sh
py server.py --port 9000         # pilih port awal
py server.py --no-browser       # jangan buka browser otomatis
py server.py --host 0.0.0.0     # akses dari jaringan lokal (untuk HP)
```

Untuk memakai dari HP di jaringan yang sama, jalankan dengan `--host 0.0.0.0`,
buka URL LAN yang tercetak di HP, lalu pakai tombol "Ambil / Pilih Gambar".
(Kamera langsung butuh HTTPS, jadi di HP tombol itu membuka aplikasi kamera.)

## Coba cepat

Buka aplikasi, lalu klik **Coba Contoh** di area tengah. Foto dokumen asli
(halaman buku di atas meja) akan dimuat, sudutnya terdeteksi otomatis, lalu
klik **Lihat hasil** untuk melihat dokumen yang sudah diratakan dan dibersihkan.
Lanjutkan ke **Ekspor PDF** untuk menyimpan hasilnya.

## Alur pemakaian

1. Tambahkan satu atau beberapa gambar halaman.
2. Seret bulatan hijau di canvas untuk menyesuaikan sudut dokumen.
3. Pilih filter (Magic / Abu / H/P) dan atur kecerahan/kontras.
4. Klik "Lihat hasil" untuk pratinjau.
5. Ulangi untuk halaman lain, atur urutan di sidebar.
6. Klik "Ekspor PDF" dan simpan hasilnya.

## Test

```powershell
.\Test-CamScanner.ps1
```

## Struktur

```
camscanner-clone/
├── server.py              # server statis kecil (stdlib saja)
├── public/
│   ├── index.html
│   ├── styles.css
│   ├── app.js             # scan kamera, crop, filter, OCR, ekspor PDF
│   └── vendor/            # OpenCV.js + jscanify + Tesseract.js (library publik, disimpan lokal)
├── Start-CamScanner.bat
├── Start-CamScanner.ps1
└── Test-CamScanner.ps1
```
