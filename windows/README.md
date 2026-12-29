# Teleflix for Windows (Electron + React + TypeScript + TDLib)

Desktop port of **Teleflix** using the same core tools as the Android app:

- **TDLib** (`tdl` + `prebuilt-tdlib` `tdjson.dll`) for Telegram authentication, channel browsing, media grouping, thumbnails, and downloads
- **Local HTTP Streaming Proxy** (`http://127.0.0.1:<port>/file/...` with HTTP Range support & auth token)
- **External Player Launcher** (auto-detects MPV, VLC, or system default on Windows)
- **Cinemeta Discovery** (`https://v3-cinemeta.strem.io`) for Movies, TV Series, and Search
- **Batch Download Manager** with concurrency queue and multi-part split-pack combiner
- **Teleflix Dark UI** including the right-click/`⋯` action sheet, multi-select batch bar, Copy/View Stream Link, and File/Media Info

## Local Development (on Windows)

```bash
cd windows
npm install
npm run build
npm start
```

## Build Windows `.exe` (NSIS Installer + Portable)

```bash
cd windows
npm run dist:win
```

Outputs are created in `windows/release/`.

Or push changes under `windows/` to GitHub to trigger the **Build Teleflix Windows (.exe)** workflow (`.github/workflows/build-windows.yml`).
