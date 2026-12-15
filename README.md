<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo-light.svg" alt="Kino" width="300">
  </picture>
</p>

<p align="center">
  <strong>Your movies and shows, streamed from your own server.</strong><br>
  One Docker container. No account with anyone, no API keys, no tracking.
</p>

<p align="center">
  <a href="https://github.com/GrantM28/kino/releases"><img src="https://img.shields.io/badge/release-0.9.2-F5A300" alt="Release 0.9.2"></a>
  <a href="#install"><img src="https://img.shields.io/badge/docker-ghcr.io%2Fgrantm28%2Fkino-0B0B0C?logo=docker&logoColor=white" alt="Docker image"></a>
  <img src="https://img.shields.io/badge/platforms-amd64%20%7C%20arm64-0B0B0C" alt="amd64 and arm64">
  <img src="https://img.shields.io/badge/metadata-no%20API%20key%20needed-0B0B0C" alt="No API key needed">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0B0B0C" alt="MIT license"></a>
</p>

<p align="center">
  <img src="docs/images/screenshots/home.png" alt="Kino's home screen" width="900">
</p>

Point Kino at your folders and it:
- finds your movies and shows, with artwork, descriptions, cast and ratings
- plays them in any browser, converting on the fly (on your GPU if you have one) when a device can't play a file as-is
- remembers where everyone in the house stopped watching

**Contents:** [Screenshots](#screenshots) · [Features](#features) · [Install](#install) · [First run](#first-run) · [Remote access](#remote-access) · [Configuration](#configuration) · [Naming your files](#naming-your-files) · [Development](#development) · [Roadmap](#roadmap)

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/screenshots/movie.png" alt="A movie page with cast and recommendations"><br><sub><b>Title pages:</b> cast with photos, details, the trailer, and more like this</sub></td>
    <td width="50%"><img src="docs/images/screenshots/person.png" alt="An actor's page"><br><sub><b>People:</b> age, birthplace, a short bio, and their other work</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/screenshots/library.png" alt="A movie library's Discover tab"><br><sub><b>Libraries:</b> Discover rows (recommended, trending, your genres) and an A–Z All titles grid</sub></td>
    <td><img src="docs/images/screenshots/settings.png" alt="Appearance settings"><br><sub><b>Make it yours:</b> four themes, any accent color, your own home rows</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/screenshots/security.png" alt="Account security settings"><br><sub><b>Secure by default:</b> two-step sign-in, sessions, security log</sub></td>
    <td align="center"><img src="docs/images/screenshots/phone.png" alt="A title page on a phone" width="260"><br><sub><b>Installable app</b> on phones and desktops</sub></td>
  </tr>
</table>

<sub>Screenshots are from a real Kino server. The settings pages are from a fresh test server.</sub>

## Features

**Watching**
- **Plays everything:** Kino checks what each browser can decode. Files it can play are sent as-is; the rest are converted to HLS on the fly with the bundled ffmpeg. When only the container or audio is the problem (an H.264 MKV in Safari, DTS audio in Chrome), the video is copied rather than re-encoded, so it keeps full quality and costs the server almost nothing. Seeking is instant either way.
- **GPU acceleration:** NVIDIA NVENC, Intel Quick Sync and VA-API (Intel/AMD), detected automatically, with fallback to the CPU.
- **HDR on SDR screens:** HDR10 and HLG are tone mapped to SDR when converted, so colors don't wash out. With a GPU it runs on the GPU (CUDA, OpenCL, VA-API or Quick Sync, whichever passes a test at startup), so 4K HDR conversion doesn't load the CPU. Devices that play HDR get the original file.
- **Custom player:**
  - a seek bar showing the buffer, with a thumbnail of the frame under the pointer (made the first time a title is played)
  - menus for quality, audio language and subtitles
  - picture-in-picture and keyboard shortcuts
  - an up-next countdown between episodes, starting when the credits roll
- **On the TV:** the [Kino TV app](apps/tv/README.md) for Android TV, Google TV and Fire TV is built for the remote, with its own player and a Live TV guide. Download `kino-tv.apk` from the latest [release](https://github.com/GrantM28/kino/releases/latest). A TV's own browser gets the web app's TV mode, and so does any device where it's turned on in Settings.
- **Skip intro:** after each scan, Kino listens to the episodes of each season and finds the theme they share near the start (the intro) and near the end (the credits). The player then shows **Skip intro** while it plays, or skips it by itself if you turn that on in **Settings → Playback**. Episodes that share nothing, and movies, simply get no button.
- **Watch together:** start a room from the player and send its link to people on your server. Play, pause, skipping and the next episode stay in step for everyone, with a chat beside the video. Each person watches on their own account, so parental limits and library access still apply.
- **Subtitles:** `.srt` and `.vtt` files beside your videos, plus text subtitles inside MKV/MP4 files. They turn on automatically in your preferred language. From the player's subtitle menu you can:
  - turn them on or off and switch language
  - fix their timing for that title (or press G / H while watching)
  - change their size, color, background and position
  - as an admin, add an `.srt`/`.vtt` file, or find one on [OpenSubtitles](https://www.opensubtitles.com) (needs an API key, see Configuration)

  Subtitles added this way are kept in Kino's data folder, so read-only media folders are fine. Rescans leave them alone.
- **Library pages with Discover and All titles tabs**, for movies and TV. All titles has an A–Z bar down the right edge to jump to a letter. Discover shows rows instead of one long grid: continue watching, recommended for you, new releases, recently added (new episodes, for TV), a seasonal row, a daily pick of things you haven't seen, and your library's top genres. With a TMDB key it adds **Trending this week**, **Popular right now** and **Must watch** (TMDB's top rated that you haven't seen), matched to the titles you have. The rankings are fetched in the background and kept for six hours.
- **Continue watching, up next, My List, genres, and recommendations:** "More like this" on every title and "Because you watched …" on Home, from shared genres, skipping what you've finished and respecting parental limits.
- **Recommended for you and seasonal picks** on Home and in Discover. Recommendations come from the genres you watch, with recent, finished and binged titles counting most, and leave out what you've started or saved. The seasonal row changes with the month: Halloween frights in October, holiday favorites in December, summer blockbusters, and so on.
- **Favorites and the ⋯ menu on title pages.** Favorite a title with the heart (favorites get their own Home row and steer recommendations). The ⋯ menu holds My List and Media info, and for admins Subtitles, **Edit metadata**, **Images**, Refresh metadata and Fix match. Edited details and chosen, uploaded or removed artwork (poster, backdrop, logo, episode thumbnail) are kept through every later refresh until you revert them; Fix match clears them. Uploaded images are re-encoded like downloaded ones, never stored as sent.
- **Music and audiobooks.** Add a Music or Audiobooks library next to your movies and shows.
  - **Music** is read from its tags (artist, album artist, album, track, disc, year, genre), or from `Artist/Album (Year)/01 - Title` names when untagged. Browse albums and artists, then play an album, an artist or a shuffle.
  - **Audiobooks** are a folder per book (with `CD 1`/`Disc 2` folders folded in) or one `.m4b` file per book. Chapters come from the files' chapter marks, else one per file. A book plays as one recording, and your place is saved as you listen, for each profile, so it picks up on any device. There's a speed control (0.75× to 2×), ±30-second skips, and a chapter list.
  - **Queue and sleep timer:** *Play next* and *Add to queue* on any track, a queue you can trim, and a sleep timer (5 to 90 minutes, or the end of the chapter or track).
  - **One player for the whole app:** listening carries on while you browse, comes back paused after a reload, and works from phone lock screens and headphone buttons. Covers come from `cover.jpg`/`folder.jpg` in the folder or the art inside the files. Formats browsers can't play (WMA, APE, ALAC…) are converted to MP3 once.
  - **On Home:** *Continue listening* and *Recently added music* rows, and search finds artists, albums and books.
- **Live TV and DVR.** Add an HDHomeRun tuner (by its IP address) or an IPTV `.m3u` playlist in **Settings → Live TV**, and **Live TV** appears in the menu.
  - **Guide:** a grid of channels against time, six hours at a time, with search. It comes from any XMLTV address you give, the playlist's own `x-tvg-url`, or for an HDHomeRun without one, SiliconDust's guide (which needs their DVR subscription). It refreshes every four hours. Admins can hide channels nobody watches.
  - **Watching:** channels are converted to H.264 in the browser's HLS player, deinterlaced, with the same GPU encoder as everything else. Everyone on the same channel shares one tuner, a channel nobody is watching stops after 45 seconds, and the tuner count is respected. Up and down change channel.
  - **Recording:** record one showing, a whole series, or only new episodes; an episode already recorded isn't recorded again. Recordings start a minute early, run two minutes late, copy the broadcast as it is (no quality loss), and win over live viewing when every tuner is busy. Play them in Kino, even while they're still recording, or download the `.ts` file.
  - Live TV is for profiles without a rating limit or library restriction, since broadcast TV carries no ratings Kino could check.
- **Recently added follows your files.** Titles are dated by when their file arrived in the media folder (its creation time where the file system keeps one, else its modification time), not by when Kino first scanned it, so a library scanned all at once still has a true order. A show is dated by its newest episode, and a replaced file counts as newly added. Cards in those rows and title pages show the date ("Added 3 days ago", "Updated yesterday"). Existing titles are corrected on the next scan.
- **A different banner on every visit:** Home's banner shows a random set of titles with artwork.

**Your library**
- **Movies and TV libraries,** scanned on startup, on a schedule, and on demand.
- **Metadata with zero setup:** TVmaze (shows) and Wikidata + Wikipedia (movies) need no API key. They supply artwork, descriptions, genres, ratings, age ratings, cast, and episode titles and stills. Add a TMDB key and TMDB is tried first, with the free sources as fallback. Local `poster.jpg`/`fanart.jpg` files always win, and NFO files from Kodi, Jellyfin, Emby, tinyMediaManager or Radarr/Sonarr are read: their ids match titles exactly and their details take priority. Titles no source has a backdrop for get one taken from the video itself.
- **Trailers:** trailer files beside your media play right on the title page. Otherwise a **Trailer** button opens the official trailer on YouTube, from TMDB, Wikidata or an NFO file. Kino itself never loads anything from YouTube.
- **Cast with photos and person pages:** click an actor to see their age, birth date and place, a short bio from Wikipedia or TMDB, the titles you have with them, and what else they're known for.
- **Collections:** movies from the same series (The Matrix films, the Toy Story films) are grouped automatically, from TMDB or Wikidata. Each collection has its own page with the films in release order, how many you've watched, and a button for the next one.
- **Fix match** for when a source picks the wrong title. Your choice survives rescans.
- **Media info** on every movie and episode: file size, format, bitrate, video quality and codec, HDR, and every audio and subtitle track. Admins also see where the file is on the server.
- **Admin dashboard and server settings.** Settings has a sidebar: the Dashboard, your own settings, then the server's (Libraries, Metadata, Conversion, Live TV, Users, Security log). API keys, metadata sources, the scan schedule, conversion limits and background jobs can be changed there, with no restart.
- **Admin dashboard** (Settings → Dashboard): what the server is doing right now, with progress, speed and time left for scans and artwork lookups; who is watching and whether it plays directly or is converted, with buttons to stop someone's playback or send them a message; library totals, titles still waiting for artwork or not found; users and recent sign-in events. It refreshes every two seconds.
- **New libraries show up fast:** every library's folders are read first, then artwork and details are filled in. A big movie library's lookups never hold up your TV shows.

**On every device**
- **Profiles:** everyone who signs in on a device appears on a "Who's watching?" screen, so a family TV or tablet switches people in one tap. Each person picks an avatar and can add a PIN, which keeps their profile locked until it is entered.
- **Installable app:** add Kino to a phone's home screen or install it on a desktop. It opens full screen with its own icon, and fits around notches and home indicators. Use the account menu's **Install app** (in Safari: Share → Add to Home Screen).

**Make it yours**
- **Four themes:** Midnight, OLED black, Slate and Daylight.
- **A wall of your posters** behind the sign-in and profile screens, on devices someone has already signed in on. A new device sees a plain screen, so your library isn't shown to strangers.
- **Any accent color,** three poster sizes, and a choice of which home rows appear and in what order.
- **Per-user playback defaults:** quality, audio language, subtitle language and look, and autoplay.

**Built to be exposed to the internet**
- **Sign-in:** first-run setup code, two-step verification (any authenticator app) with recovery codes, rate-limited sign-in, and a session manager.
- **Accounts:** a security log, roles for admins and members, and parental controls: limit a member to chosen libraries and a highest age rating.
- **Browser and container hardening:** strict security headers, CSRF protection, and a locked-down container.

See [SECURITY.md](SECURITY.md) for the full threat model.

## Install

Pick whichever suits your server. All of them end at the same [first run](#first-run).

| Method | Best for |
| --- | --- |
| [Docker Compose](#docker-compose-recommended) | Most Linux servers. Recommended. |
| [`docker run`](#docker-run) | A quick try, or scripts. |
| [Portainer, Unraid, TrueNAS, Synology](#portainer-unraid-truenas-synology) | Container dashboards and NAS apps. |
| [Build the image yourself](#build-the-image-yourself) | Running unreleased changes, or your own fork. |
| [Without Docker](#without-docker) | A plain Linux machine with Node.js and systemd. |

Images are published to `ghcr.io/grantm28/kino` for **amd64** and **arm64**, such as a Raspberry Pi 4 or 5. On a Pi, files your devices can play directly, or that only need their audio or container changed, work well; re-encoding video needs a GPU or a fast CPU. Every image is published only after the full test suite passes inside it.

| Tag | What it is |
| --- | --- |
| `latest` | The newest build of `main`. Every merge is tested before it is published. |
| `0.9.2` | A [release](https://github.com/GrantM28/kino/releases). Pin one to upgrade on your own schedule. |
| `sha-1a2b3c4` | One exact build, for rolling back. |

> [!NOTE]
> While the repository is private, so are its images. Sign in once on the server with a [personal access token](https://github.com/settings/tokens) that has the `read:packages` scope:
> `echo YOUR_TOKEN | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin`

### Docker Compose (recommended)

1. Make a folder for Kino, and in it a `config` folder the container can write to (it runs as uid 1000, never as root):

   ```sh
   mkdir -p ~/kino/config && cd ~/kino
   sudo chown 1000:1000 config
   ```

2. Save this as `compose.yaml`, changing the two media paths to where your files are:

   ```yaml
   services:
     kino:
       image: ghcr.io/grantm28/kino:latest
       container_name: kino
       restart: unless-stopped
       ports:
         - "8092:8092"
       environment:
         TMDB_API_KEY: ""            # optional, see Configuration
         HTTPS: "false"              # "true" behind HTTPS, see Remote access
         TRUST_PROXY: "false"        # "true" behind a reverse proxy or tunnel
       volumes:
         - ./config:/config
         - kino-transcodes:/transcodes
         - /path/to/movies:/media/movies:ro
         - /path/to/tv:/media/tv:ro
         - /dev/dri:/dev/dri         # Intel/AMD GPU, see below
       device_cgroup_rules:
         - "c 226:* rmw"
       user: root                    # only to join the GPU's group, then it runs as uid 1000
       read_only: true
       tmpfs:
         - /tmp:size=64m
       cap_drop:
         - ALL
       cap_add:
         - SETUID
         - SETGID
       security_opt:
         - no-new-privileges:true
       pids_limit: 512

   volumes:
     kino-transcodes:
   ```

   The `/dev/dri`, `device_cgroup_rules`, `user` and `cap_add` lines turn on Intel Quick Sync and AMD/Intel VA-API with nothing to look up, and do nothing on a machine without a GPU ([details](#gpu-acceleration)). The [`compose.yaml`](compose.yaml) in this repository is the same file with every option explained.

3. Start it:

   ```sh
   docker compose up -d
   ```

**Update:** `docker compose pull && docker compose up -d`. The database upgrades itself.

### `docker run`

The same container in one command:

```sh
docker run -d --name kino --restart unless-stopped \
  -p 8092:8092 \
  -v ~/kino/config:/config \
  -v kino-transcodes:/transcodes \
  -v /path/to/movies:/media/movies:ro \
  -v /path/to/tv:/media/tv:ro \
  -v /dev/dri:/dev/dri --device-cgroup-rule 'c 226:* rmw' --user root \
  --read-only --tmpfs /tmp:size=64m \
  --cap-drop ALL --cap-add SETUID --cap-add SETGID \
  --security-opt no-new-privileges:true --pids-limit 512 \
  ghcr.io/grantm28/kino:latest
```

**Update:** `docker pull ghcr.io/grantm28/kino:latest`, then `docker rm -f kino` and run the command again. Your library and settings live in `~/kino/config`, so nothing is lost.

### Portainer, Unraid, TrueNAS, Synology

Any container manager works. Use these settings:

| Setting | Value |
| --- | --- |
| Image | `ghcr.io/grantm28/kino:latest` |
| Port | container `8092` → any host port |
| Volume: settings | a folder on the host → `/config` (writable by uid 1000) |
| Volume: temporary files | a folder or volume → `/transcodes` |
| Volume: media | each media folder → under `/media`, read-only |
| Restart policy | unless stopped |
| GPU (Intel/AMD) | device or path `/dev/dri`; run as `root` with the `SETUID` and `SETGID` capabilities, see [GPU acceleration](#gpu-acceleration) |

- **Portainer:** *Stacks → Add stack* and paste the Compose file above.
- **Unraid:** *Docker → Add Container*, fill in the settings above, and map media from `/mnt/user/...`. Make the settings folder writable first: `mkdir -p /mnt/user/appdata/kino && chown 1000:1000 /mnt/user/appdata/kino`.
- **TrueNAS SCALE:** *Apps → Discover Apps → Custom App* with the settings above.
- **Synology:** *Container Manager → Project → Create*, and paste the Compose file above.

### Build the image yourself

```sh
git clone https://github.com/GrantM28/kino.git && cd kino
docker compose up -d --build
```

The repository's `compose.yaml` builds from source. The build runs the type checker and every test, including real video conversion with the bundled ffmpeg, and stops if anything fails. To update: `git pull && docker compose up -d --build`.

### Without Docker

You need **Node.js 24 or newer** and **ffmpeg**. Any recent ffmpeg works. [jellyfin-ffmpeg](https://jellyfin.org/docs/general/installation/linux#repository-manual) is the one the image ships, with the best GPU and HDR support.

```sh
git clone https://github.com/GrantM28/kino.git /opt/kino && cd /opt/kino
npm ci && npm run build
```

Run it as its own user with systemd. Save this as `/etc/systemd/system/kino.service`:

```ini
[Unit]
Description=Kino media server
After=network-online.target
Wants=network-online.target

[Service]
User=kino
WorkingDirectory=/opt/kino
ExecStart=/usr/bin/node server/src/main.ts
Environment=NODE_ENV=production
Environment=PORT=8092
Environment=DATA_DIR=/var/lib/kino
Environment=TRANSCODE_DIR=/var/cache/kino
Environment=LIBRARY_ROOTS=/srv/media
# With jellyfin-ffmpeg:
# Environment=FFMPEG_PATH=/usr/lib/jellyfin-ffmpeg/ffmpeg
# Environment=FFPROBE_PATH=/usr/lib/jellyfin-ffmpeg/ffprobe
StateDirectory=kino
CacheDirectory=kino
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=true
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo useradd --system --no-create-home kino
sudo systemctl daemon-reload && sudo systemctl enable --now kino
journalctl -u kino -f      # shows the setup code
```

For GPU conversion, add the `kino` user to the `render` and `video` groups. **Update:** `git pull && npm ci && npm run build && sudo systemctl restart kino`.

## First run

1. Get the one-time setup code from the log: `docker logs kino` (or `journalctl -u kino` without Docker). It proves the person setting up Kino can see the server.
2. Open `http://SERVER-IP:8092`, enter the code, and create your admin account.
3. Go to **Settings → Libraries → Add library** and choose your folders with **Browse…**. In Docker, these are the paths *inside* the container, such as `/media/movies`.

Kino scans the folders and looks everything up. A few hundred titles take a few minutes; free metadata services are asked politely, one request at a time. Then turn on **two-step verification** under **Settings → Account**, and add the rest of the household under **Settings → Users**.

### GPU acceleration

The image ships Jellyfin's ffmpeg build, so there is nothing else to install.

- **Intel or AMD** (including the graphics built into most Intel CPUs, for Quick Sync): the compose file and `docker run` command above already do it. `/dev/dri` and the `c 226:* rmw` rule give the container the GPU's device files, and work as a plain empty folder on a machine without one. Starting as `root` with `SETUID`/`SETGID` lets Kino join the group that owns those files, whatever its id is on your host, before it drops to uid 1000 for good. Prefer to keep it non-root from the start? Leave out `user` and `cap_add`, and add `group_add: ["<id>"]` with the id from `stat -c %g /dev/dri/renderD128`.
- **NVIDIA:** install the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html), then add `runtime: nvidia` and the environment variables `NVIDIA_VISIBLE_DEVICES=all` and `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`.

**Settings → Activity** shows which encoder Kino picked and what is being converted right now.

## Remote access

Kino is built to face the internet, but put HTTPS in front of it. Whichever you choose, set **`HTTPS=true`** (Secure cookies and HSTS) and **`TRUST_PROXY=true`** (sign-in limits see each visitor's real address), and turn on two-step verification for admins.

<details>
<summary><b>Cloudflare Tunnel</b>: no open ports, no certificates to manage</summary>

Create a tunnel in the Cloudflare dashboard (*Zero Trust → Networks → Tunnels*). Point its public hostname at `http://kino:8092` and add the connector to the same Compose file:

```yaml
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: "your-tunnel-token"
```

You can then remove Kino's `ports:` section, since nothing else needs to reach it.
</details>

<details>
<summary><b>Caddy</b>: automatic HTTPS certificates</summary>

```caddy
kino.example.com {
    reverse_proxy localhost:8092
}
```
</details>

<details>
<summary><b>nginx</b></summary>

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name kino.example.com;
    # ssl_certificate and ssl_certificate_key here

    location / {
        proxy_pass http://127.0.0.1:8092;
        proxy_set_header Host $host;   # required: Kino checks requests come from its own address
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;           # stream video as it is read
    }
}
```
</details>

> [!IMPORTANT]
> The proxy must pass the original `Host` header through, as these examples do. Without it, sign-in fails with "Cross-site request blocked".

## Configuration

Everything works with the defaults. The settings marked ⚙ can also be changed in the web app, under **Settings → Metadata**, **Conversion** or **Libraries**, and take effect at once without a restart. There, API keys are tested with their service before they're saved, and are never shown again in full. An environment variable that is set (not empty) wins, and the web app shows that setting as fixed by the container.

Set these as environment variables:

| Variable | Default | What it does |
| --- | --- | --- |
| `TMDB_API_KEY` ⚙ | *(empty)* | Optional [TMDB](https://www.themoviedb.org/settings/api) v3 API key or v4 read access token. Adds TMDB ahead of the free sources, with more backdrops and broader coverage, and the Trending, Popular and Must watch rows in libraries. |
| `OPENSUBTITLES_API_KEY` ⚙ | *(empty)* | Optional key from [OpenSubtitles](https://www.opensubtitles.com/consumers) for searching subtitles from the player. The key allows 5 downloads a day; sign in to an OpenSubtitles account in **Settings → Metadata** for more. |
| `METADATA_SOURCES` ⚙ | `tmdb,tvmaze,wikidata` | Sources to use, in order (`tmdb` needs the key). `none` turns online lookups off. |
| `HTTPS` | `false` | `true` when users reach Kino over HTTPS: Secure, `__Host-` cookies and HSTS. |
| `TRUST_PROXY` | `false` | `true` only when a proxy or tunnel in front sets `CF-Connecting-IP` / `X-Forwarded-For`. |
| `LIBRARY_ROOTS` | `/media` in the image | Folders libraries must be inside, comma-separated. Empty means anywhere. |
| `HARDWARE_ACCELERATION` | `auto` | `auto`, `none`, `nvenc`, `qsv` or `vaapi`. |
| `HARDWARE_TONE_MAPPING` | `true` | Map HDR to SDR on the GPU when a test at startup shows it works: CUDA or OpenCL with NVIDIA, VA-API or Quick Sync with Intel, OpenCL with others. `false` keeps it on the CPU. |
| `MAX_TRANSCODES` ⚙ | `3` | How many videos may be converted at once. `0` turns conversion off. |
| `TRICKPLAY` ⚙ | `true` | Generate seek-bar preview thumbnails on first play (key frames only, one title at a time). |
| `DETECT_INTROS` ⚙ | `true` | Find intros and end credits in TV episodes after each scan, for the skip buttons. Reads up to the first 10 and last 8 minutes of audio per episode, once per file, one season at a time. |
| `VIDEO_ARTWORK` ⚙ | `true` | When no source has a backdrop or episode still, take the most detailed of a few frames from the video. |
| `RENDER_DEVICE` | `/dev/dri/renderD128` | GPU device for VA-API and Quick Sync. |
| `SCAN_INTERVAL_MINUTES` ⚙ | `60` | How often libraries are rescanned. `0` turns this off. |
| `PORT` | `8092` | Port Kino listens on. |
| `DATA_DIR` | `/config` | Database, artwork and settings. Back this folder up. |
| `TRANSCODE_DIR` | `/transcodes` | Temporary conversion files. They are deleted when playback stops. |
| `RECORDINGS_DIR` | `$DATA_DIR/recordings` | Where live TV recordings are saved, as `Title/Title - S01E02 - Episode (date time).ts`. Point it at a large disk. |
| `FFMPEG_PATH`, `FFPROBE_PATH` | bundled | Only needed without Docker, to use a specific ffmpeg. |

**Backups:** stop Kino and copy the `config` folder. It holds the database (accounts, watch history, settings) and downloaded artwork.

## Naming your files

```
movies/
  The Matrix (1999)/The Matrix (1999).mkv
  The Matrix (1999)/The Matrix (1999).en.srt
  The Matrix (1999)/Trailers/Teaser.mp4
  Arrival (2016).mp4
  Arrival (2016)-trailer.mp4
tv/
  Severance (2022)/
    Season 01/Severance - S01E01 - Good News About Hell.mkv
    Season 01/Severance - S01E02.mkv
music/
  Radiohead/OK Computer (1997)/01 - Airbag.flac
  Radiohead/OK Computer (1997)/cover.jpg
audiobooks/
  Frank Herbert/Dune/01 - Book One.mp3
  Frank Herbert/Dune/02 - Book Two.mp3
  Andy Weir/Project Hail Mary.m4b
```

- **Movies** can be loose files or in their own folders. Release names work too: quality, codec and edition tags after the year (`1080p`, `x265`, `REMASTERED`, `MULTi`, `Criterion`…) are ignored, so `The Thing 1982 REMASTERED` is read as *The Thing* (1982).
- **Shows** need one folder per show. Episodes need `S01E02` or `1x02` in the name; season folders are optional.
- **Subtitles** sit beside the video with the same name, plus an optional language and flags, like `.en.srt`, `.spa.forced.srt` or `.English.sdh.vtt`.
- **Your own artwork:** `poster.jpg` (or `folder.jpg`, `cover.jpg`) and `fanart.jpg` (or `backdrop.jpg`, `background.jpg`) in a title's folder are used instead of downloaded artwork.
- **NFO files:** `movie.nfo` or `<video name>.nfo` for a movie, `tvshow.nfo` in a show's folder, and `<episode name>.nfo` for an episode, as Kodi, Jellyfin, Emby, tinyMediaManager and Radarr/Sonarr write them.
  - **Exact matches:** an IMDb, TMDB, TVDB, TVmaze or Wikidata id in the NFO matches the title exactly, with no search by name. This works without a TMDB key, through TVmaze and Wikidata.
  - **Your details win:** the NFO's own title, plot, tagline, year, rating, age rating, genres and YouTube `<trailer>` take priority over any online source.
  - **Titles no source knows**, such as home videos, are described by the NFO alone, cast included.
  - **Edits are picked up:** an edited NFO is read again on the next scan.
- **Trailers:** any video in a `Trailers` folder, or `trailer.mp4` (`trailer2.mkv`…) in a title's own folder, or `<movie name>-trailer.mp4` beside a loose movie. Trailer files are never listed as titles of their own.
- **Music:** tags win over names. Albums group by album artist, so a compilation stays together; `CD 1`/`Disc 2` folders become discs of their album.
- **Audiobooks:** a folder of audio files is one book, in file-name order (`2` before `10`), unless every file has a track tag. Several `.m4b` files side by side are a book each. The author comes from the tags or the top folder.
- **Ignored folders:** `Extras`, `Featurettes`, `Samples` and similar.

**Settings → Libraries** lists any file a scan had to skip. If a title is matched wrong, open it and use **Fix match**.

## Development

Needs Node.js 24 or newer; install ffmpeg to run the conversion tests locally.

```sh
npm install
npm run build        # builds the web app into web/dist
npm run dev          # server on http://localhost:8092, restarts on changes
npm run dev:web      # optional: hot-reloading UI on http://localhost:5173 (proxies /api)
npm test             # API, security, playback, metadata and parser tests
npm run typecheck
```

The server is TypeScript that Node runs directly: no compile step and no runtime dependencies.

| Path | What it holds |
| --- | --- |
| `server/src/app.ts` | the HTTP server, security headers and CSRF checks |
| `server/src/routes/` | `accounts.ts` (sign-in, 2FA, sessions, preferences), `admin.ts` (users, libraries, logs), `media.ts` (browsing, playback) |
| `server/src/auth.ts`, `totp.ts`, `security.ts`, `access.ts` | passwords, sessions, two-factor, rate limits, audit log, parental controls |
| `server/src/playback.ts`, `transcode.ts`, `probe.ts`, `trickplay.ts` | direct-play decisions, HLS conversion, ffprobe, seek previews |
| `server/src/markers.ts`, `fingerprint.ts` | intro and credits detection by audio fingerprint |
| `server/src/scanner.ts`, `metadata.ts`, `providers/` | scanning, artwork and metadata from TMDB, TVmaze and Wikidata |
| `server/src/catalog.ts`, `db.ts` | queries and database migrations |
| `server/src/live.ts`, `live-sources.ts` | live TV: tuners, the guide, live streams and recordings |

The web app is React in `web/src`. Pages are in `pages/` and the custom player is `pages/Player.tsx`.

## Roadmap

1. **Native TV apps:** the [Kino TV app](apps/tv/README.md) runs on Android TV, Google TV and Fire TV now. Apple TV is next, then LG webOS, Samsung Tizen and Fire TV's Vega OS.
2. **Roku**, after that.

## License

Kino is free and open source under the [MIT License](LICENSE): use it, change it and share it, as long as the copyright notice comes along.
