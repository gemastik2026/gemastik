FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS dependencies
WORKDIR /usr/src/app
COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/patch-playwright-test.ts scripts/ci/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY packages/mcp-apps/package.json packages/mcp-apps/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @gemastik/dpmptsp-mcp-server --legacy-peer-deps --include=optional --prefer-offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=cache,target=/root/.npm \
    npm prune --workspace @gemastik/dpmptsp-mcp-server --omit=dev --legacy-peer-deps --no-audit --no-fund

FROM dependencies AS development

COPY packages/mcp-apps packages/mcp-apps
RUN npm run build --workspace @gemastik/mcp-apps
COPY systems/dpmptsp/mcp-server systems/dpmptsp/mcp-server
WORKDIR /usr/src/app/systems/dpmptsp/mcp-server
ENV NODE_ENV=development
CMD ["sh", "-c", "npm run dev --workspace @gemastik/dpmptsp-mcp-server"]
EXPOSE 8201

FROM development AS builder
WORKDIR /usr/src/app
RUN npm run build --workspace @gemastik/dpmptsp-mcp-server

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS production
WORKDIR /usr/src/app/systems/dpmptsp/mcp-server
COPY --from=builder /usr/src/app/systems/dpmptsp/mcp-server/dist ./dist
COPY --from=builder /usr/src/app/systems/dpmptsp/mcp-server/package.json ./
COPY --from=runtime-deps /usr/src/app/node_modules /usr/src/app/node_modules
COPY --from=builder /usr/src/app/packages/mcp-apps/dist /usr/src/app/packages/mcp-apps/dist
COPY --from=builder /usr/src/app/packages/mcp-apps/package.json /usr/src/app/packages/mcp-apps/package.json
RUN groupadd --system appgroup \
 && useradd --system --uid 1001 --gid appgroup --create-home appuser
USER 1001
EXPOSE 8201
ENV NODE_ENV=production
HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8201/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "dist/main.js"]
