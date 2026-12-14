# Security

Kino is built to be exposed to the internet behind a tunnel or reverse proxy. This document states what it protects, from whom, how, and what it leaves to you.

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's **Report a vulnerability** (private advisory) on this repository. Reports get a reply within a week.

## What Kino protects

| Asset | Why it matters |
| --- | --- |
| Account passwords | Reused passwords would expose other services. |
| Session cookies | Possession equals being signed in. |
| Two-factor secrets and recovery codes | A second factor is worthless if stolen. |
| The server's filesystem | Kino reads media folders; it must not become a way to read anything else. |
| The host's CPU, GPU and disk | Conversion is expensive and must not be a denial-of-service lever. |
| Watch history and preferences | Private to each user. |

## Who it defends against

- **Anyone on the internet** who can reach the sign-in page.
- **A signed-in, non-admin user** trying to reach admin functions, other users' data, or files outside the libraries.
- **A malicious website** the user visits while signed in (cross-site request forgery, clickjacking).
- **A crafted media or subtitle file** placed in a library.
- **Someone who obtains a copy of the database** (for example from a backup).

Kino trusts its **admins** with library locations and user accounts. `LIBRARY_ROOTS` limits even admins to approved folders. It also trusts the **host** it runs on.

## Controls

### Accounts and sign-in

- **First-run setup needs a one-time code** printed to the server log. A stranger who reaches a fresh install first can't claim it.
- **Passwords:** at least 10 characters. Common passwords and passwords containing the username are refused. They are hashed with **scrypt** (N=2¹⁵, r=8, p=1) and a per-user random salt. The hash records its parameters, so they can be raised later. Unknown usernames are checked against a dummy hash, so response timing doesn't reveal which accounts exist. At most four hashes run at once.
- **Rate limiting:** 10 failed sign-ins per client address and 20 per username, both per 15 minutes. Only failures count. Behind a proxy, set `TRUST_PROXY=true` so the real client address is used. Without it, forwarded headers are ignored, because anyone could forge them.
- **Two-factor sign-in (TOTP, RFC 6238):**
  - Optional per user, and works with any authenticator app.
  - A correct password for a two-factor account yields only a one-time ticket: valid for 5 minutes, 5 code attempts, and only from the same address.
  - Each code is accepted once (replay protection), with ±30 s clock tolerance.
  - The 10 recovery codes are stored only as SHA-256 hashes and work once each.
  - Turning two-factor on or off, or regenerating codes, requires the password.
- **The last admin** can't be deleted or demoted.
- **Per-user restrictions:** an admin can limit a member to some libraries and to a highest age rating (G, PG, PG-13, R or NC-17, with TV ratings mapped alongside). The limits are enforced in the database queries behind every list, search, genre and home row, and on every request that names a title: details, streams, playback, subtitles, artwork and progress. Hidden titles answer "not found", exactly like missing ones. Titles without a known rating are hidden from rating-limited users. Admins are never restricted.

### Sessions

- **Tokens:** 256-bit random tokens in an `HttpOnly`, `SameSite=Lax` cookie. With `HTTPS=true` the cookie is `Secure` and uses the `__Host-` prefix. The database stores only a SHA-256 of each token, so a stolen database contains no usable sessions.
- **Lifetime:** a session expires after 30 days idle or 90 days total.
- **Revocation:**
  - Changing your password ends your other sessions.
  - An admin resetting a password or changing a role ends all of that user's sessions.
  - You can see your sessions (device, address, last use) and end any of them.

### Profiles on a shared device

- **What a profile is:** everyone who signs in on a browser is remembered there, in a second `HttpOnly` cookie listing that device's session tokens (at most 8). The profile picker switches between them without a password. It grants nothing the cookie did not already hold, and signing in again replaces your older session on that device rather than adding one.
- **PINs:** a user can add a 4–8 digit PIN, which needs their password to set, change or remove. It is stored as a scrypt hash, like a password.
  - When someone switches away from a profile with a PIN, its session is locked in the database. A locked session signs nobody in, even with its raw token, until the PIN unlocks it.
  - Wrong PINs count against the client address and the username, like wrong passwords. The fifth wrong PIN on one session ends it, and only the password brings that profile back.
- **Leaving a device:** signing out removes only your profile. **Manage profiles** removes anyone's profile from the device, which ends that session; it needs no PIN because it grants nothing.

### Requests and the browser

- **Cross-site request forgery:** every state-changing request must be `application/json`, and a browser-supplied `Origin` (or `Sec-Fetch-Site`) must be this site. The cookie is also `SameSite=Lax`.
- **Headers on every response:**
  - a strict Content-Security-Policy: `script-src 'self'`, no inline scripts, `object-src 'none'`, `frame-ancestors 'none'`
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`
  - `Permissions-Policy`
  - HSTS when `HTTPS=true`
- **Input:**
  - Bodies are JSON, capped at 64 KB.
  - Every field is type- and range-checked.
  - User preferences are stored only for known keys with validated values; a color must be a `#rrggbb` hex.
  - SQL is always parameterized.
- **Output:** React escapes all text. Metadata from TMDB and file names are never inserted as HTML.
- **Errors:** internal errors return a generic message; details go only to the server log.
- **Timeouts:** 20 s for headers and 60 s for receiving a request. Long video responses are unaffected.

### Files

- **No paths from clients:** media is served only by item id, artwork only by file names matching `[\w-]+\.(jpg|png|webp)` inside the artwork folder, and subtitles only by id. The web app's static files are confined to their own folder after path resolution.
- **Library locations:** libraries must resolve (symbolic links followed) inside `LIBRARY_ROOTS`. In the image this is `/media`.
- **Folder picker:** the admin-only picker for library locations lists folder names (never files) inside `LIBRARY_ROOTS`, after resolving symbolic links. It doesn't offer symbolic links, and it skips hidden and NAS housekeeping folders.
- **Scanning:**
  - Only video and subtitle extensions are considered.
  - Symbolic links inside libraries are not followed.
  - Library folders can be mounted read-only, as the example compose file does.
- **Added subtitles:** only admins can add subtitles from the player or OpenSubtitles. Uploads are limited to 2 MB and must contain SRT or WebVTT cue timings. They are stored as WebVTT under random names in the data folder (`subtitles/`, mode 600) and never beside your media. Only these can be removed from the app; files beside the video can't.
- **Poster wall:** the sign-in and profile screens show posters only to a device that remembers a signed-in profile. They show only titles every profile remembered there may see, so a kid profile on the device limits the wall to its ratings. Posters are served by item id after the same check.

### ffmpeg and conversion

- **No shell, ever:**
  - ffmpeg and ffprobe always run from an argument array.
  - The input is a path from the database, never from a request.
  - Encoder settings come from a fixed table.
- **Local files only:** `-protocol_whitelist file` stops a crafted playlist, concat or reference file in a library from making ffmpeg fetch URLs or read other files.
- **Session ownership:** conversion sessions are 128-bit random ids, checked against their owner on every request. Segment names must match `seg<number>.ts`.
- **Resource limits:**
  - `MAX_TRANSCODES` limits simultaneous conversions (default 3).
  - Idle sessions stop after 60 s and their files are deleted.
  - ffmpeg is paused when it gets far ahead of the viewer.
  - Subtitle extraction runs at most two at a time, with a timeout.
  - Intro detection decodes one season's audio at a time (one ffmpeg process, mono 8 kHz, at most 10 minutes per run, 10-minute timeout), and fingerprinting gives the event loop a turn every few dozen milliseconds. Results are exposed only inside an episode's details, behind the same access checks.
  - Seek-preview thumbnails are generated one title at a time, from key frames only, with a 30-minute timeout. They are served only by item id and a numeric sheet index, with the same access checks as the video.

### Installed app (service worker)

The service worker caches only Kino's own static files: hashed `/assets/*`, the page shell and the icons. It never caches `/api/*` (accounts, video, artwork, subtitles), range requests, other origins, or anything but GET, so no private data is stored on the device.

### Outbound connections

Kino contacts only metadata services, and only while scanning (OpenSubtitles is the exception, below):
- `api.tvmaze.com`
- `www.wikidata.org`, `query.wikidata.org` and `en.wikipedia.org`
- `api.themoviedb.org`, only with a key

Requests carry a generic `Kino` User-Agent and nothing about your server or users. `METADATA_SOURCES=none` stops them.

Artwork is downloaded under these rules:
- only over HTTPS
- only from `image.tmdb.org`, `static.tvmaze.com`, `upload.wikimedia.org`, `thumb.wikimedia.org` and `commons.wikimedia.org`, with redirects checked against the same list
- only with an image content type, and only up to 15 MB

Everything else is skipped. Browsers load artwork from Kino itself, never from a third party. Text from these services is stored and shown as plain text.

**OpenSubtitles** is contacted only when `OPENSUBTITLES_API_KEY` is set, and only when an admin searches or downloads from the player:
- What is sent: the title, year, season and episode, the TMDB id, the requested language, and the video's OpenSubtitles hash. The hash is computed from the file size and its first and last 64 KB; the file itself is never sent.
- Downloads are followed only to HTTPS links on `opensubtitles.com` or `opensubtitles.org`, without redirects, and only up to 2 MB.
- The admin's OpenSubtitles username and password, if given, are stored in Kino's database so the 24-hour token can be renewed. They are never sent to a browser. Use an account that is only for OpenSubtitles.

Trailers from these services are stored only as a YouTube video id, checked to be 11 letters, digits, `-` or `_`. Kino never embeds or loads YouTube: the title page links to `youtube.com` in a new tab (`noopener noreferrer`), and only a click follows it. Trailer files from your library stream like the title they belong to, with the same access checks.

### Container

- **Privileges:**
  - The service runs as the unprivileged `node` user.
  - The application files are owned by root and read-only to it.
  - The example compose file adds a read-only root filesystem, drops all Linux capabilities, sets `no-new-privileges`, and limits process count.
- **Dependencies:** the server has no runtime npm dependencies. It uses only Node's standard library, which leaves little supply chain to compromise. The web app's dependencies are bundled at build time.
- **Build checks:**
  - CI runs `npm audit` and CodeQL (`security-extended`).
  - Dependabot proposes updates.
  - The image build fails if any test fails, including the conversion test against the bundled ffmpeg.

### Audit log

The following are recorded with time, user and address, and kept for 180 days:
- sign-ins, failures and blocks
- two-factor changes and recovery-code use
- profile switches, wrong PINs, and PIN changes
- password changes and resets
- role changes, and user and library changes
- session revocations

Admins see this in **Settings → Security log**.

## What you are responsible for

- **Serve Kino over HTTPS** when it's reachable from outside your network. Cloudflare Tunnel or a reverse proxy with a certificate both work. Then set `HTTPS=true` and `TRUST_PROXY=true`.
- **Keep the image updated** (`docker compose pull`).
- **Protect the `/config` folder.** It holds the database, so treat backups of it as sensitive.
- **Turn on two-factor sign-in** for admin accounts.

### Watch together

- **Who can join:** a room's link carries a 128-bit random id. The link alone is not enough: a viewer must be signed in to their own account and be allowed to see the room's title. Otherwise the room answers as if it did not exist.
- **Staying in:** an open room stream checks the viewer's session and access again every 20 seconds. Signing out, locking a profile, or losing access to the title drops them.
- **Changing title:** anyone in a room may play, pause, seek or change the title. A new title must be one the person changing it may see, and so must everyone present, so a room never shows anyone something their limits hide.
- **Chat:** messages are plain text, at most 500 characters, with control characters removed. They are kept in memory only (the last 50 per room) and vanish with the room.
- **Limits:** each person gets 30 changes or messages per 10 seconds in a room. There are at most 20 people per room and 100 rooms. A room ends after 10 empty minutes, after 24 hours, or when the server restarts.

## Known limitations

- **In-memory rate limits:** they reset when the server restarts.
