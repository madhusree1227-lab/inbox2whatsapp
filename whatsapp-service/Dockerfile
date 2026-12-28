FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=256" \
    MAX_SESSIONS=1 \
    MAX_CONCURRENT_LAUNCHES=1 \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi
COPY server.js ./

EXPOSE 8080

# Runs as root on purpose: Railway volumes are mounted root-owned.
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
CMD ["node", "server.js"]
