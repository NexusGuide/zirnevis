# ghcr.io/nexusguide/zirnevis-bot — build from the repository root:  docker build -f bot/Dockerfile -t zirnevis-bot .
# The bot reuses the app's DOM-free modules (zf-core, zf-tr, zf-prompt, zf-jobs, zf-fa, zf-llm, zf-models, zf-avsync), copied next to bot/ as in the repo.
# Burn-in (phase 2): ffmpeg's «subtitles» filter (libass) with fontconfig and Noto Naskh/Sans Arabic for Persian lines.
# Speech to text: ffmpeg (apk) cuts the audio; whisper.cpp's whisper-cli (built below, same version as the Android app)
# runs Whisper on this server's CPU when the admin picks the «local» engine. Models are not in the image: the admin
# downloads one from /panel into /data/models (large-v3 ≈ 3 GB). Build without it: --build-arg WHISPER=0.

# ---------- whisper.cpp (static whisper-cli; only libstdc++ and libgomp at run time) ----------
FROM node:24-alpine AS whisper
ARG WHISPER=1
ARG WHISPER_VERSION=1.9.6
ARG TARGETARCH
RUN mkdir -p /out && if [ "$WHISPER" = "1" ]; then \
      apk add --no-cache build-base cmake curl && \
      curl -fsSL --retry 3 "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${WHISPER_VERSION}.tar.gz" | tar xz -C /tmp && \
      cd "/tmp/whisper.cpp-${WHISPER_VERSION}" && \
      # amd64: AVX2/FMA/F16C (x86-64-v3, every server CPU since ~2013) instead of -march=native, so the image runs on any such host;
      # arm64: the NEON baseline
      CPUFLAGS=""; if [ "$TARGETARCH" = "amd64" ]; then CPUFLAGS="-DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON"; fi && \
      cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF $CPUFLAGS \
        -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF -DWHISPER_CURL=OFF && \
      cmake --build build -j"$(nproc)" --target whisper-cli && \
      cp build/bin/whisper-cli /out/ && strip /out/whisper-cli; \
    fi

# ---------- the bot ----------
FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache ffmpeg libstdc++ libgomp fontconfig font-noto-arabic
COPY --from=whisper /out/ /usr/local/bin/
COPY bot/package.json bot/package-lock.json bot/
RUN cd bot && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY zf-core.js zf-tr.js zf-prompt.js zf-jobs.js zf-fa.js zf-llm.js zf-models.js zf-avsync.js ./
COPY bot/src bot/src
ARG BOT_VERSION=dev
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 ZBOT_VERSION=$BOT_VERSION
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
LABEL org.opencontainers.image.source="https://github.com/NexusGuide/zirnevis" \
      org.opencontainers.image.description="ربات تلگرام زیرنویس فارسی: ترجمهٔ زیرنویس، ساخت زیرنویس از ویدیو و صدا (Whisper)، Telegram Stars، پنل مدیریت، لینک فایل و API برنامه" \
      org.opencontainers.image.licenses="MIT"
CMD ["node", "--disable-warning=ExperimentalWarning", "bot/src/main.js"]
