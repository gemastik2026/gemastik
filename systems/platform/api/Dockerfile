FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS dependencies

RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/patch-playwright-test.ts scripts/ci/
COPY systems/platform/api/package.json systems/platform/api/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @gemastik/platform-api --legacy-peer-deps --include=optional --prefer-offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=cache,target=/root/.npm \
    npm prune --workspace @gemastik/platform-api --omit=dev --legacy-peer-deps --no-audit --no-fund

FROM dependencies AS base

COPY systems/platform/api systems/platform/api

FROM base AS builder
RUN npm run build --workspace @gemastik/platform-api

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS production

RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=runtime-deps /usr/src/app/node_modules ./node_modules
COPY --from=base /usr/src/app/package.json ./package.json
COPY --from=base /usr/src/app/systems/platform/api/package.json ./systems/platform/api/package.json
COPY --from=builder /usr/src/app/systems/platform/api/dist ./systems/platform/api/dist

RUN groupadd --system appgroup \
 && useradd --system --uid 10001 --gid appgroup --create-home appuser

USER 10001:10001

EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["node", "systems/platform/api/dist/health/http-healthcheck-cli.js"]

CMD ["node", "systems/platform/api/dist/main.js"]
