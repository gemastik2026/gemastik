FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS dependencies
ENV npm_config_offline=true npm_config_audit=false npm_config_fund=false

RUN --mount=type=bind,from=offline,source=apt-bookworm,target=/offline \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf 'deb [trusted=yes] file:/offline ./\n' > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/
COPY systems/platform/api/package.json systems/platform/api/

RUN --mount=type=bind,from=offline,source=npm,target=/root/.npm,rw \
    npm ci --workspace @gemastik/platform-api --legacy-peer-deps --include=optional --offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=bind,from=offline,source=npm,target=/root/.npm,rw \
    npm prune --workspace @gemastik/platform-api --omit=dev --legacy-peer-deps --no-audit --no-fund

FROM dependencies AS base

COPY systems/platform/api systems/platform/api

FROM base AS builder
RUN npm run build --workspace @gemastik/platform-api

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS production

RUN --mount=type=bind,from=offline,source=apt-bookworm,target=/offline \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf 'deb [trusted=yes] file:/offline ./\n' > /etc/apt/sources.list \
 && apt-get update \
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
