# Media Library

A self-hosted photo and video gallery for TrueNAS. It puts every photo folder you have into one library, keeps your
folders as albums, and finds duplicates so you can clean them up safely.

- **One library:** add several folders ("sources"). Everything shows in one timeline sorted by the date the photo was taken.
- **Folders are albums:** each folder becomes an album and subfolders become nested albums. Nothing is copied or renamed.
- **Duplicates:** finds exact copies (same bytes) and similar items (resized, re-exported, WhatsApp copies) and suggests which copy to keep.
- **Safe by default:** sources are read-only unless you allow changes. Removing a file moves it to
  `<source>/.gallery-trash/…`, and you can restore it from the Trash screen.
- Videos with posters and streaming, favorites, a photo info panel (camera, lens, GPS, path on the NAS), and a phone layout you can install as a web app.

## How it works

| Part | What it does |
|---|---|
| `src/scanner.js` | Walks each source, reads EXIF/video metadata, makes thumbnails, hashes files whose size matches another file |
| `src/media.js` | Thumbnails (sharp; HEIC via heic-convert; RAW via embedded preview; video posters via ffmpeg) and perceptual hash |
| `src/dupes.js` | Exact groups by SHA-256, similar groups by perceptual hash, keeper rules |
| `src/trash.js` | Move to trash, restore, delete permanently |
| `src/server.js` | REST API + serves the web app |
| `public/` | The web app (plain HTML/CSS/JS, no build step) |
| `/data` | `library.db` (SQLite) and `thumbs/`. Safe to delete: a rescan rebuilds it (you lose favorites) |

Your files are only read, except in sources where you turned on **Allow moving duplicates to trash**.

### Keeper rules (which copy is kept)
1. Highest resolution
2. Original format (RAW, then HEIC/TIFF, then JPG/PNG, then WebP)
3. A copy in a **read-only** source wins, because it's protected and treated as the canonical one
4. Higher source **priority** (set it in Sources)
5. Oldest file

Similar items are never removed automatically. You review them group by group.

### Folder modes (per source)
- **Albums**: each folder is an album, for event folders like `Trips/Bali 2026`
- **Timeline only**: for date-sorted backups like `2024/11/…`. Photos go into the timeline but the folders don't become albums
- **One album**: the whole source is a single album

## Run on TrueNAS SCALE

1. **Publish the image.** Move `docker-build-workflow.yml` to `.github/workflows/docker.yml`, then push this folder to a
   GitHub repo named `media-library`. The workflow builds `ghcr.io/<your-user>/media-library:latest` on every push to `main`.
   In GitHub › Packages, set the package to **Public**, or add registry credentials in TrueNAS.
2. **Create a dataset** for app data, e.g. `pool/apps/media-library`, and give the `apps` user (568) write access.
   The same user needs read access to your photo datasets, and write access to any source you want to clean.
3. **Install:** go to Apps › Discover Apps › ⋮ › **Install via YAML**, paste `docker-compose.yml`, and change the `/mnt/...`
   paths and the image name.
4. Open `http://<truenas-ip>:30080`, go to **Sources › Add source**, and pick the folders under `/sources`.
5. **Turn on periodic ZFS snapshots** for your photo datasets. They're your safety net for anything.

To reach it from outside your home, use Tailscale (easiest) or a Cloudflare Tunnel rather than opening a port.
You can also set `AUTH_USER` / `AUTH_PASS` for a simple login.

## Run locally (to develop)

Needs Node 20+ and, for videos, `ffmpeg`/`ffprobe` on your PATH.

```bash
npm install
# Windows PowerShell
$env:SOURCES_ROOT="E:\Photos"; $env:DATA_DIR=".\data"; npm start
# macOS / Linux
SOURCES_ROOT=~/Pictures DATA_DIR=./data npm start
```
Then open http://localhost:3000 and add sources from inside `SOURCES_ROOT`.

## Settings (environment variables)

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `DATA_DIR` | `./data` (`/data` in Docker) | Database and thumbnails |
| `SOURCES_ROOT` | `/sources` | Sources must be inside this folder |
| `SOURCES` | – | Seed sources on first start: `Photos=/sources/photos;Phone=/sources/phone` |
| `SCAN_INTERVAL_MIN` | `60` | Automatic rescan interval, `0` = manual only |
| `SCAN_ON_START` | `true` | |
| `SCAN_CONCURRENCY` | `3` | Files processed in parallel |
| `SIMILAR_THRESHOLD` | `6` | 0–64. Higher finds more "similar" items (and more false matches) |
| `AUTH_USER`, `AUTH_PASS` | – | Optional basic-auth login |
| `TZ` | – | Your time zone, used for video dates |

## Not in v1 yet
- Transcoding videos the browser can't play (HEVC in some browsers). You can download those instead.
- Map view, search, face recognition
- Moving files into a new folder structure (the trash mechanism is designed so this can be added safely)
