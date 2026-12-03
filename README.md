# Kino

A self-hosted media server for your movies and TV shows. Point it at your folders and Kino:
- scans them and fetches artwork, descriptions, genres, ratings and cast
- streams to any browser, converting on the fly (on your GPU when you have one) when a device can't play a file as-is
- remembers where everyone in the house stopped watching

## Features

**Watching**
- **Plays everything:** Kino checks what each browser can decode. Files it can play are sent as-is; the rest are converted to HLS on the fly with the bundled ffmpeg. Seeking is instant either way.
- **GPU acceleration:** NVIDIA NVENC, Intel Quick Sync and VA-API (Intel/AMD), detected automatically, with fallback to the CPU.
- **HDR on SDR screens:** HDR10 and HLG are tone mapped to SDR when converted, so colors don't wash out. Devices that play HDR get the original file.
- **Custom player:**
  - a seek bar showing the buffer, with a thumbnail of the frame under the pointer (made the first time a title is played)
  - menus for quality, audio track and subtitles
  - picture-in-picture and keyboard shortcuts
  - an up-next countdown between episodes
- **Subtitles:** `.srt` and `.vtt` files beside your videos, plus text subtitles inside MKV/MP4 files. They turn on automatically in your preferred language.
- **Continue watching, up next, My List, genres, and recommendations:** "More like this" on every title and "Because you watched …" on Home, from shared genres, skipping what you've finished and respecting parental limits.

**Your library**
- **Movies and TV libraries,** scanned on startup, on a schedule, and on demand.
- **Metadata with zero setup:** TVmaze (shows) and Wikidata + Wikipedia (movies) need no API key. They supply artwork, descriptions, genres, ratings, age ratings, cast, and episode titles and stills. Add a TMDB key and TMDB is tried first, with the free sources as fallback. Local `poster.jpg`/`fanart.jpg` files always win. Titles no source has a backdrop for get one taken from the video itself.
- **Cast with photos and person pages:** click an actor to see their age, birth date and place, a short bio from Wikipedia or TMDB, the titles you have with them, and what else they're known for.
- **Collections:** movies from the same series (The Matrix films, the Toy Story films) are grouped automatically, from TMDB or Wikidata. Each collection has its own page with the films in release order, how many you've watched, and a button for the next one.
- **Fix match** for when TMDB picks the wrong title. Your choice survives rescans.

**On every device**
- **Installable app:** add Kino to a phone's home screen or install it on a desktop. It opens full screen with its own icon, and fits around notches and home indicators. Use the account menu's **Install app** (in Safari: Share → Add to Home Screen).

**Make it yours**
- **Four themes:** Midnight, OLED black, Slate and Daylight.
- **Any accent color,** three poster sizes, and a choice of which home rows appear and in what order.
- **Per-user playback defaults:** quality, subtitle language and size, and autoplay.

**Built to be exposed to the internet**
- **Sign-in:** first-run setup code, two-step verification (any authenticator app) with recovery codes, rate-limited sign-in, and a session manager.
- **Accounts:** a security log, roles for admins and members, and parental controls: limit a member to chosen libraries and a highest age rating.
- **Browser and container hardening:** strict security headers, CSRF protection, and a locked-down container.

See [SECURITY.md](SECURITY.md) for the full threat model.

## Run it with Docker

1. Optional: get a free TMDB key at <https://www.themoviedb.org/settings/api>. Kino fetches metadata without one; a key adds TMDB's backdrops and broader coverage.
2. Copy `compose.yaml` to your server and edit the media paths, for example `/mnt/user/media/movies:/media/movies:ro`. Create the `config` folder so the container's user (uid 1000) can write to it:

   ```sh
   mkdir -p config && sudo chown 1000:1000 config
   ```

3. Start it, then read the one-time setup code from the log:

   ```sh
   TMDB_API_KEY=your-key docker compose up -d
   docker logs kino
   ```

4. Open `http://SERVER-IP:8096`, enter the setup code, and create your admin account.
5. Go to **Settings → Libraries** and add `/media/movies` (Movies) and `/media/tv` (TV Shows). Use the paths *as the container sees them*.

To update, run `docker compose pull && docker compose up -d` (or `docker compose build` if building locally). The database upgrades itself.

### GPU acceleration

The image ships Jellyfin's ffmpeg build, so no ffmpeg install is needed. Give the container access to your GPU:

- **Intel or AMD:** in `compose.yaml`, uncomment `devices: /dev/dri` and `group_add`. Set `group_add` to the host's render group id: `getent group render | cut -d: -f3`.
- **NVIDIA:** install the NVIDIA Container Toolkit on the host, then uncomment `runtime: nvidia` and the two `NVIDIA_*` lines.

**Settings → Activity** shows which encoder Kino picked and what is being converted right now.

### Behind Cloudflare Tunnel or a reverse proxy

Set `HTTPS=true`, which turns on Secure cookies and HSTS, and `TRUST_PROXY=true`, so sign-in limits see each visitor's real address. Turn on two-step verification for admin accounts.

### Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `TMDB_API_KEY` | *(empty)* | Optional TMDB v3 API key or v4 read access token. Adds TMDB ahead of the free sources. |
| `METADATA_SOURCES` | `tmdb,tvmaze,wikidata` | Sources to use, in order (`tmdb` needs the key). `none` turns online lookups off. |
| `HTTPS` | `false` | `true` when users reach Kino over HTTPS: Secure, `__Host-` cookies and HSTS. |
| `TRUST_PROXY` | `false` | `true` only when a proxy or tunnel in front sets `CF-Connecting-IP` / `X-Forwarded-For`. |
| `LIBRARY_ROOTS` | `/media` in the image | Folders libraries must be inside, comma-separated. Empty means anywhere. |
| `HARDWARE_ACCELERATION` | `auto` | `auto`, `none`, `nvenc`, `qsv` or `vaapi`. |
| `MAX_TRANSCODES` | `3` | How many videos may be converted at once. `0` turns conversion off. |
| `TRICKPLAY` | `true` | Generate seek-bar preview thumbnails on first play (key frames only, one title at a time). |
| `VIDEO_ARTWORK` | `true` | When no source has a backdrop or episode still, take the most detailed of a few frames from the video. |
| `RENDER_DEVICE` | `/dev/dri/renderD128` | GPU device for VA-API and Quick Sync. |
| `SCAN_INTERVAL_MINUTES` | `60` | How often libraries are rescanned. `0` turns this off. |
| `PORT` | `8096` | Port inside the container. |
| `DATA_DIR` | `/config` | Database, artwork and settings. |
| `TRANSCODE_DIR` | `/transcodes` | Temporary conversion files. They are deleted when playback stops. |

### Naming your files

```
movies/
  The Matrix (1999)/The Matrix (1999).mkv
  The Matrix (1999)/The Matrix (1999).en.srt
  Arrival (2016).mp4
tv/
  Severance (2022)/
    Season 01/Severance - S01E01 - Good News About Hell.mkv
    Season 01/Severance - S01E02.mkv
```

- **Movies** can be loose files or in their own folders.
- **Shows** need one folder per show. Episodes need `S01E02` or `1x02` in the name; season folders are optional.
- **Subtitles** sit beside the video with the same name, plus an optional language and flags, like `.en.srt`, `.spa.forced.srt` or `.English.sdh.vtt`.
- **Ignored folders:** `Extras`, `Featurettes`, `Trailers` and similar.

**Settings → Libraries** lists any file a scan had to skip.

## Development

Needs Node.js 24 or newer; install ffmpeg to run the conversion test locally.

```sh
npm install
npm run build        # builds the web app into web/dist
npm run dev          # server on http://localhost:8096, restarts on changes
npm run dev:web      # optional: hot-reloading UI on http://localhost:5173 (proxies /api)
npm test             # API, security, playback, metadata and parser tests
npm run typecheck
```

The server is TypeScript that Node runs directly: no compile step and no runtime dependencies. The code is organized as follows:

| Path | What it holds |
| --- | --- |
| `server/src/app.ts` | the HTTP server, security headers and CSRF checks |
| `server/src/routes/` | `accounts.ts` (sign-in, 2FA, sessions, preferences), `admin.ts` (users, libraries, logs), `media.ts` (browsing, playback) |
| `server/src/auth.ts`, `totp.ts`, `security.ts` | passwords, sessions, two-factor, rate limits, audit log |
| `server/src/playback.ts`, `transcode.ts`, `probe.ts` | direct-play decisions, HLS conversion, ffprobe |
| `server/src/scanner.ts`, `metadata.ts`, `subtitles.ts`, `catalog.ts`, `db.ts` | scanning, TMDB, subtitles, queries, migrations |

The web app is React in `web/src`. Pages are in `pages/` and the custom player is `pages/Player.tsx`.

## Roadmap

1. **Keyframe-aware remuxing:** when only the container or audio needs changing, copy the video instead of re-encoding it.
2. **Hardware tone mapping** (OpenCL/VPP) to take HDR conversion off the CPU on GPU servers.
3. **Profiles:** avatars and quick switching between people on one device.
4. **NFO files and trailers.**
5. **Music and audiobooks** libraries.
6. **Watch together:** synchronized playback with friends.
7. **Intro and credits skipping.**
8. **Live TV and DVR** with an HDHomeRun tuner.
9. **TV apps** (Android TV, Apple TV, Roku); phones and desktops already install the web app.
