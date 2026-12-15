FROM node:22-bookworm-slim AS dependencies

# hadolint ignore=DL3008
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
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

# hadolint ignore=DL3008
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

CMD ["node", "systems/platform/api/dist/main.js"]
