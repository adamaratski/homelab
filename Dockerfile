# ── Build stage: install dependencies, typecheck, bundle server and web ──
FROM node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run typecheck
# Produces dist/server.cjs and dist/web/
RUN npm run build

# ── Runtime stage: only the bundle, default data and presets ──
FROM node:26-alpine
WORKDIR /app

ENV NODE_ENV=production \
    DATA_DIR=/data \
    DB_DIR=/data/db \
    PORT=8080 \
    WEB_DIR=/app/dist/web \
    DEFAULTS_DIR=/app/defaults \
    PRESETS_DIR=/app/presets \
    EXAMPLES_DIR=/app/examples

COPY --from=build /app/dist ./dist
COPY data-example ./defaults
COPY presets ./presets
COPY examples ./examples

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1

CMD ["node", "dist/server.cjs"]
