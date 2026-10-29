# syntax=docker/dockerfile:1
#
# One image family for both processes. The Playwright base ships Node.js and
# Chromium matching the installed `playwright` package (keep the tag in sync
# with node_modules/playwright/package.json).
#
#   docker build --target web    -t ledo-web .
#   docker build --target worker -t ledo-worker .

ARG PLAYWRIGHT_VERSION=1.64.1

FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN chown pwuser:pwuser /app

# ── Dependencies (incl. dev deps: tsx and drizzle-kit are used at runtime) ──
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ── Next.js build (standalone output) ───────────────────────────────────────
FROM deps AS build
COPY . .
# src/lib/env.ts validates DATABASE_URL at import time; nothing connects during build.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build
RUN mkdir -p public && npm run build

# ── Web: `node server.js` from the standalone bundle ────────────────────────
FROM base AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=pwuser:pwuser /app/.next/standalone ./
COPY --from=build --chown=pwuser:pwuser /app/.next/static ./.next/static
COPY --from=build --chown=pwuser:pwuser /app/public ./public
RUN mkdir -p screenshots && chown pwuser:pwuser screenshots
USER pwuser
EXPOSE 3000
CMD ["node", "server.js"]

# ── Worker (also runs migrations): TypeScript sources run through tsx ──────
FROM deps AS worker
ENV NODE_ENV=production
COPY --chown=pwuser:pwuser . .
RUN mkdir -p screenshots && chown pwuser:pwuser screenshots
USER pwuser
# Same as `npx tsx worker/index.ts`, but node is PID-1's direct child so
# SIGTERM reaches the worker's graceful-shutdown handler.
CMD ["node", "--import", "tsx", "worker/index.ts"]
