# CamScan Clone

A lightweight document scanner in the browser, in the spirit of CamScanner.
Take a photo of a document, adjust the four corners, let the app flatten it
(perspective correction), clean it up with scan filters, and export everything
as a single PDF.

Everything runs locally on your machine. No cloud, no upload, no external
dependencies - just Python's standard library and plain HTML/CSS/JS.

## Features

- Add pages from image files, live camera scan, drag & drop, or clipboard paste
- Automatic document edge detection powered by [OpenCV.js](https://docs.opencv.org/) + [jscanify](https://github.com/ColonelParrot/jscanify)
- OCR text recognition with [Tesseract.js](https://github.com/naptha/tesseract.js) (Indonesian + English, selectable), with progress, copy-to-clipboard, TXT and real DOCX export
- Zoom and pan canvas (mouse wheel, buttons, drag) with fit-to-screen reset
- Duplicate pages, dark mode (persisted), per-page filtering and reordering
- OCR language data is downloaded once from the Tesseract CDN on first use (the rest of the app stays offline)
- Four-corner crop with live perspective correction (full homography, bilinear sampling)
- Scan filters: Original, Magic color (auto white balance), Grayscale, Black & White (Otsu threshold), Sharpen
- Shadow removal (illumination flattening)
- Brightness and contrast sliders
- Rotate pages, reorder, delete
- Export multi-page PDF (A4) or the active page as JPG; batch-export all pages as a ZIP of JPGs
- Print the processed document directly (A4 print stylesheet)
- OCR word-box overlay on the preview, undo/redo, keyboard shortcuts (Ctrl+Z/Y/O/E/P, Delete, +/-, F, V, 1-5)
- Responsive layout, works on desktop and phone browsers
- Indonesian UI

## Requirements

- Python 3.8+ (for the local static server only)
- A modern browser (Chrome, Edge, Firefox, Safari)

No pip packages are needed.

## Usage

Double-click `Start-CamScanner.bat`, or:

```sh
py server.py
```

Then open <http://127.0.0.1:8710/> (the browser opens automatically).

Options:

```sh
py server.py --port 9000          # choose starting port
py server.py --no-browser        # don't open the browser
py server.py --host 0.0.0.0      # expose to your LAN (for your phone)
```

To use it from a phone on the same network, run with `--host 0.0.0.0`, open the
printed LAN URL on the phone, and use the "Ambil / Pilih Gambar" button.
(Direct camera streaming needs HTTPS, so on the phone the button opens the
camera app instead.)

## Quick check

Open the app and click **Coba Contoh** in the center area. A real document
photo (a book page on a wooden table) is loaded, its corners are detected
automatically, then click **Lihat hasil** to see the flattened, cleaned page.
Use **Ekspor PDF** to save the result.

## Test

```powershell
.\Test-CamScanner.ps1
```

## Structure

```
camscanner-clone/
├── server.py              # tiny static server (stdlib only)
├── public/
│   ├── index.html
│   ├── styles.css
│   ├── app.js             # camera scan, crop, filters, OCR, PDF export
│   └── vendor/            # OpenCV.js + jscanify + Tesseract.js (public libraries, stored locally)
├── Start-CamScanner.bat
├── Start-CamScanner.ps1
└── Test-CamScanner.ps1
```
