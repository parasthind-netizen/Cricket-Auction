# syntax=docker/dockerfile:1.7
# Techsara Auction Arena — one image for the API, the worker and the migration job.
ARG NODE_IMAGE=node:24.22.3-bookworm-slim

# ---------- build ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV CI=true
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    CLIENT_DIST_DIR=/app/dist/client \
    UPLOAD_DIR=/data/uploads \
    WORKER_HEARTBEAT_FILE=/tmp/techsara-worker-heartbeat
# prisma (CLI, for `migrate deploy`) and dotenv are runtime dependencies;
# postinstall runs `prisma generate`, so the schema must be present first.
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /data/uploads && chown -R node:node /data /app
USER node
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server/main.js"]
