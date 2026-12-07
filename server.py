#!/usr/bin/env python3
"""CamScan Clone - server lokal untuk web app pemindai dokumen.

Hanya memakai standard library. Menyajikan folder public/ di localhost
(atau LAN dengan --host 0.0.0.0) supaya kamera browser bisa dipakai.
"""

from __future__ import annotations

import argparse
import http.server
import socket
import threading
import webbrowser
from functools import partial
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".webmanifest": "application/manifest+json",
    }

    def end_headers(self) -> None:
        if self.path.startswith("/vendor/"):
            self.send_header("Cache-Control", "public, max-age=86400")
        else:
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt: str, *args) -> None:
        if getattr(self.server, "verbose", False):
            super().log_message(fmt, *args)


def lan_ip() -> str | None:
    """Tebak alamat IP LAN mesin ini tanpa benar-benar mengirim data."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))  # alamat dokumentasi, tidak dikirimi paket nyata
            return s.getsockname()[0]
    except OSError:
        return None


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Server lokal CamScan Clone")
    parser.add_argument("--host", default="127.0.0.1", help="127.0.0.1 (default) atau 0.0.0.0 untuk LAN")
    parser.add_argument("--port", type=int, default=8710, help="Port awal (default 8710)")
    parser.add_argument("--no-browser", action="store_true", help="Jangan buka browser otomatis")
    parser.add_argument("--verbose", action="store_true", help="Tampilkan log request")
    args = parser.parse_args(argv)

    handler = partial(Handler, directory=str(PUBLIC))

    httpd = None
    port = args.port
    for candidate in range(args.port, args.port + 25):
        try:
            httpd = http.server.ThreadingHTTPServer((args.host, candidate), handler)
            port = candidate
            break
        except OSError:
            continue
    if httpd is None:
        raise SystemExit(f"Tidak ada port kosong dari {args.port} sampai {args.port + 24}")

    httpd.daemon_threads = True
    httpd.verbose = args.verbose  # type: ignore[attr-defined]

    url = f"http://{'127.0.0.1' if args.host in ('0.0.0.0', '::') else args.host}:{port}/"
    print(f"CamScan Clone berjalan di {url}")
    if args.host in ("0.0.0.0", "::"):
        ip = lan_ip()
        if ip:
            print(f"Untuk HP di jaringan yang sama: http://{ip}:{port}/")
        print("  Catatan: kamera langsung (getUserMedia) butuh HTTPS; di HP pakai tombol 'Ambil / Pilih Gambar'.")
    print("Tekan Ctrl+C untuk berhenti.")

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nBerhenti.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
