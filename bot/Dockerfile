# ghcr.io/nexusguide/zirnevis-bot — build from the repository root:  docker build -f bot/Dockerfile -t zirnevis-bot .
# The bot reuses the app's DOM-free modules (zf-core, zf-tr, zf-jobs, zf-fa, zf-llm), copied next to bot/ as in the repo.
FROM node:24-alpine
WORKDIR /app
COPY bot/package.json bot/package-lock.json bot/
RUN cd bot && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY zf-core.js zf-tr.js zf-jobs.js zf-fa.js zf-llm.js ./
COPY bot/src bot/src
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
LABEL org.opencontainers.image.source="https://github.com/NexusGuide/zirnevis" \
      org.opencontainers.image.description="ربات تلگرام زیرنویس فارسی: ترجمهٔ زیرنویس با Telegram Stars، پنل مدیریت، لینک فایل و API برنامه" \
      org.opencontainers.image.licenses="MIT"
CMD ["node", "--disable-warning=ExperimentalWarning", "bot/src/main.js"]
