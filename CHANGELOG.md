# Changelog

All notable changes to CamScan Clone are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project uses [Semantic Versioning](https://semver.org/).

## 1.0.0 - 2026-12-06

First public release.

### Added

- Add pages from image files, camera capture, drag & drop or clipboard paste.
- Four-corner crop with full homography perspective correction.
- Scan filters (original, magic color, grayscale, black & white) plus brightness/contrast.
- Rotate, reorder and delete pages; multi-page A4 PDF export.
- Local static server (`server.py`, stdlib only) with LAN mode for the phone.
- Self test (`Test-CamScanner.ps1`) and GitHub Actions CI.
## 1.2.0 - 2026-12-06

### Added

- Undo / redo for page edits (buttons + Ctrl+Z / Ctrl+Y).
- Print the document (button + Ctrl+P).
- Export every page as JPG inside a ZIP.
- Show the OCR text boxes on a page.

## 1.1.0 - 2026-12-06

### Added

- Live camera scan with automatic document edge detection (OpenCV.js + jscanify, stored locally in `public/vendor/`).
- OCR with Tesseract.js (Indonesian + English): progress bar, copy to clipboard, TXT export.
- Sharpen filter and shadow removal (illumination flattening).
- Export the active page as JPG (in addition to the multi-page PDF).

### Changed

- READMEs document the new features and the one-time OCR language data download.
