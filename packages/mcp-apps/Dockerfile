FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS dependencies

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/patch-playwright-test.ts scripts/ci/
COPY packages/mcp-apps/package.json packages/mcp-apps/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @gemastik/mcp-apps --include=optional --prefer-offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=cache,target=/root/.npm \
    npm prune --workspace @gemastik/mcp-apps --omit=dev --no-audit --no-fund

FROM dependencies AS build

COPY packages/mcp-apps packages/mcp-apps

RUN npm run build:ui --workspace @gemastik/mcp-apps \
 && npm run build --workspace @gemastik/mcp-apps

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS production

WORKDIR /usr/src/app
ENV NODE_ENV=production

COPY --from=build /usr/src/app/package.json ./package.json
COPY --from=runtime-deps /usr/src/app/node_modules ./node_modules
COPY --from=build /usr/src/app/packages/mcp-apps/package.json ./packages/mcp-apps/package.json
COPY --from=build /usr/src/app/packages/mcp-apps/dist ./packages/mcp-apps/dist

USER 1000:1000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["node", "-e", "import('./packages/mcp-apps/dist/index.js').then(()=>process.exit(0)).catch(()=>process.exit(1))"]

CMD ["node", "-e", "console.log('mcp-apps build image ready')"]
