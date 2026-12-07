# CamScan Clone

Pemindai dokumen ringan di browser, terinspirasi CamScanner. Foto dokumen,
atur keempat sudutnya, aplikasi akan meratakan gambar (koreksi perspektif),
membersihkannya dengan filter scan, lalu mengekspor semuanya jadi satu PDF.

Semua berjalan lokal di komputer kamu. Tanpa cloud, tanpa upload, tanpa
dependency eksternal - cukup standard library Python dan HTML/CSS/JS biasa.

## Fitur

- Tambah halaman dari file gambar, kamera (di HP), drag & drop, atau paste clipboard
- Crop empat sudut dengan koreksi perspektif langsung (homografi penuh, sampling bilinear)
- Filter scan: Asli, Magic color (white balance otomatis), Grayscale, Hitam/Putih (threshold Otsu)
- Slider kecerahan dan kontras
- Putar halaman, ubah urutan, hapus
- Ekspor PDF multi-halaman (ukuran A4, tiap halaman ditanam sebagai JPEG)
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
│   └── app.js             # crop, filter, ekspor PDF
├── Start-CamScanner.bat
├── Start-CamScanner.ps1
└── Test-CamScanner.ps1
```
