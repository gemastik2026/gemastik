FROM node:22-bookworm-slim AS dependencies

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY systems/dukcapil/api/package.json systems/dukcapil/api/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @gemastik/dukcapil-api --legacy-peer-deps --include=optional --prefer-offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=cache,target=/root/.npm \
    npm prune --workspace @gemastik/dukcapil-api --omit=dev --legacy-peer-deps --no-audit --no-fund

# TypeORM resolves the workspace's pinned SQLite driver from the root.
RUN mv systems/dukcapil/api/node_modules/better-sqlite3 node_modules/better-sqlite3

FROM dependencies AS base

COPY systems/dukcapil/api systems/dukcapil/api

FROM base AS development

ENV NODE_ENV=development
EXPOSE 8000
CMD ["npm", "run", "dev", "--workspace", "@gemastik/dukcapil-api"]

FROM base AS builder
RUN npm run build --workspace @gemastik/dukcapil-api

FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=runtime-deps /usr/src/app/node_modules ./node_modules
COPY --from=base /usr/src/app/package.json ./package.json
COPY --from=base /usr/src/app/systems/dukcapil/api/package.json ./systems/dukcapil/api/package.json
COPY --from=builder /usr/src/app/systems/dukcapil/api/dist ./systems/dukcapil/api/dist

RUN groupadd --system appgroup \
  && useradd --system --uid 10001 --gid appgroup --create-home appuser \
  && mkdir -p /data \
  && chown appuser:appgroup /data

USER 10001:10001

EXPOSE 8000

CMD ["node", "systems/dukcapil/api/dist/main.js"]
