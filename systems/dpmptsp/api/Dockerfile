FROM node:22-bookworm AS dependencies

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.mjs scripts/ci/
COPY systems/dpmptsp/api/package.json systems/dpmptsp/api/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @gemastik/dpmptsp-api --legacy-peer-deps --include=optional --prefer-offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=cache,target=/root/.npm \
    npm prune --workspace @gemastik/dpmptsp-api --omit=dev --legacy-peer-deps --no-audit --no-fund

FROM dependencies AS development

COPY systems/dpmptsp/api systems/dpmptsp/api

WORKDIR /usr/src/app/systems/dpmptsp/api

ENV NODE_ENV=development

EXPOSE 8000

CMD ["sh", "-c", "npm run dev --workspace @gemastik/dpmptsp-api"]

FROM development AS builder
WORKDIR /usr/src/app
RUN npm run build --workspace @gemastik/dpmptsp-api

FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=builder /usr/src/app/package.json ./package.json
COPY --from=runtime-deps /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/systems/dpmptsp/api/package.json ./systems/dpmptsp/api/package.json
COPY --from=builder /usr/src/app/systems/dpmptsp/api/dist ./systems/dpmptsp/api/dist

RUN groupadd --system appgroup \
  && useradd --system --uid 10001 --gid appgroup --create-home appuser \
  && mkdir -p /data \
  && chown appuser:appgroup /data

USER 10001:10001

EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "systems/dpmptsp/api/dist/main.js"]
