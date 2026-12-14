# syntax=docker/dockerfile:1

# ---- Runtime base: Node.js plus Jellyfin's ffmpeg build --------------------
# jellyfin-ffmpeg carries the hardware encoders (NVIDIA NVENC, Intel Quick Sync,
# VA-API for Intel/AMD) and their user-space drivers, so GPU conversion works
# without installing anything on the host beyond the GPU driver itself.
FROM node:24-bookworm-slim AS runtime-base
ARG DEBIAN_FRONTEND=noninteractive
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg tini; \
    install -d -m 0755 /etc/apt/keyrings; \
    curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main" > /etc/apt/sources.list.d/jellyfin.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends jellyfin-ffmpeg7 ocl-icd-libopencl1; \
    # NVIDIA's OpenCL driver comes from the host through the container toolkit; this tells the loader its name.
    install -d /etc/OpenCL/vendors; \
    echo 'libnvidia-opencl.so.1' > /etc/OpenCL/vendors/nvidia.icd; \
    apt-get purge -y --auto-remove curl gnupg; \
    rm -rf /var/lib/apt/lists/*; \
    /usr/lib/jellyfin-ffmpeg/ffmpeg -hide_banner -version | head -n 1
ENV PATH=/usr/lib/jellyfin-ffmpeg:$PATH \
    FFMPEG_PATH=/usr/lib/jellyfin-ffmpeg/ffmpeg \
    FFPROBE_PATH=/usr/lib/jellyfin-ffmpeg/ffprobe

# ---- Build: install dev tools, type-check, build the web app ---------------
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run typecheck && npm run build

# ---- Test: the whole suite against the bundled ffmpeg ----------------------
# Runs the real conversion test with the exact ffmpeg the image ships.
FROM runtime-base AS test
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/server ./server
# The remote-control navigation test checks web code that has no DOM in it.
COPY --from=build /app/web/src/remote.ts ./web/src/remote.ts
RUN npm test && touch /tested

# ---- Final image -----------------------------------------------------------
FROM runtime-base
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8092 \
    DATA_DIR=/config \
    TRANSCODE_DIR=/transcodes \
    WEB_DIR=/app/web/dist \
    LIBRARY_ROOTS=/media
# Depending on the test stage makes the build fail if any test fails.
COPY --from=test /tested /tmp/.tested
COPY --from=build --chown=root:root /app/package.json ./
COPY --from=build --chown=root:root /app/server/src ./server/src
COPY --from=build --chown=root:root /app/web/dist ./web/dist
COPY --chown=root:root --chmod=755 docker/entrypoint.sh /app/docker/entrypoint.sh
RUN mkdir -p /config /transcodes /media && chown node:node /config /transcodes
# Check the entrypoint: started as root, it must end up as uid 1000 in the GPU device's group.
RUN set -eux; \
    mkdir /tmp/dri; touch /tmp/dri/renderD128; chgrp 44 /tmp/dri/renderD128; \
    KINO_DRI_DIR=/tmp/dri /app/docker/entrypoint.sh sh -c 'test "$(id -u)" = 1000 && id -G | tr " " "\n" | grep -qx 44'; \
    rm -rf /tmp/dri
# Application files stay owned by root and read-only to the service user. The
# image runs as uid 1000; compose.yaml starts it as root instead so the
# entrypoint can join the GPU's group before dropping to uid 1000.
USER node
VOLUME ["/config", "/transcodes"]
EXPOSE 8092
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/app/docker/entrypoint.sh"]
CMD ["node", "server/src/main.ts"]
