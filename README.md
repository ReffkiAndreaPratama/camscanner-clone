# CamScan Clone

A lightweight document scanner in the browser, in the spirit of CamScanner.
Take a photo of a document, adjust the four corners, let the app flatten it
(perspective correction), clean it up with scan filters, and export everything
as a single PDF.

Everything runs locally on your machine. No cloud, no upload, no external
dependencies - just Python's standard library and plain HTML/CSS/JS.

## Features

- Add pages from image files, camera capture (on mobile), drag & drop, or clipboard paste
- Four-corner crop with live perspective correction (full homography, bilinear sampling)
- Scan filters: Original, Magic color (auto white balance), Grayscale, Black & White (Otsu threshold)
- Brightness and contrast sliders
- Rotate pages, reorder, delete
- Multi-page PDF export (A4, each page embedded as JPEG)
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
│   └── app.js             # crop, filters, PDF export
├── Start-CamScanner.bat
├── Start-CamScanner.ps1
└── Test-CamScanner.ps1
```
