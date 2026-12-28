# One image for the whole app: React frontend, /api server and the WhatsApp worker.
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN npm install -g bun@1
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN npm run build && rm -rf node_modules && bun install --frozen-lockfile --production

FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=8080 \
    MAX_SESSIONS=1 \
    MAX_CONCURRENT_LAUNCHES=1 \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app/whatsapp-service
COPY whatsapp-service/package*.json ./
RUN npm ci --omit=dev

WORKDIR /app
COPY whatsapp-service/server.js ./whatsapp-service/
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/build ./build
COPY package.json start.mjs ./

EXPOSE 8080

# Runs as root on purpose: Railway volumes are mounted root-owned.
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
CMD ["node", "start.mjs"]
