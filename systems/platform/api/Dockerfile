FROM node:22-bookworm-slim AS dependencies

RUN sed -i \
      -e 's@^URIs: http://deb.debian.org/debian-security$@URIs: http://snapshot.debian.org/archive/debian-security/20261217T000000Z@' \
      -e 's@^URIs: http://deb.debian.org/debian$@URIs: http://snapshot.debian.org/archive/debian/20261217T000000Z@' \
      /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Check-Valid-Until=false update \
 && apt-get install -y --no-install-recommends poppler-utils=22.12.0-2+deb12u3 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.mjs scripts/ci/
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

FROM node:22-bookworm-slim AS production

RUN sed -i \
      -e 's@^URIs: http://deb.debian.org/debian-security$@URIs: http://snapshot.debian.org/archive/debian-security/20261217T000000Z@' \
      -e 's@^URIs: http://deb.debian.org/debian$@URIs: http://snapshot.debian.org/archive/debian/20261217T000000Z@' \
      /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Check-Valid-Until=false update \
 && apt-get install -y --no-install-recommends poppler-utils=22.12.0-2+deb12u3 \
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
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "systems/platform/api/dist/main.js"]
