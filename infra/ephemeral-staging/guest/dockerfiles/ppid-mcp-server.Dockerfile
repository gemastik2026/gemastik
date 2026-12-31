FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS dependencies
ENV npm_config_offline=true npm_config_audit=false npm_config_fund=false

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY packages/mcp-apps/package.json packages/mcp-apps/

RUN --mount=type=bind,from=offline,source=npm,target=/root/.npm,rw \
    npm ci --workspace @gemastik/ppid-mcp-server --legacy-peer-deps --include=optional --offline --no-audit --no-fund

FROM dependencies AS runtime-deps

RUN --mount=type=bind,from=offline,source=npm,target=/root/.npm,rw \
    npm prune --workspace @gemastik/ppid-mcp-server --omit=dev --legacy-peer-deps --no-audit --no-fund

FROM dependencies AS base

COPY packages/mcp-apps packages/mcp-apps
RUN npm run build --workspace @gemastik/mcp-apps

COPY systems/ppid/mcp-server systems/ppid/mcp-server
COPY systems/ppid/contracts systems/ppid/contracts

FROM base AS development

ENV NODE_ENV=development

WORKDIR /usr/src/app

EXPOSE 8001

CMD ["npm", "run", "dev", "--workspace", "@gemastik/ppid-mcp-server"]

FROM base AS builder
RUN npm run build --workspace @gemastik/ppid-mcp-server

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=runtime-deps /usr/src/app/node_modules ./node_modules
COPY --from=base /usr/src/app/package.json ./package.json
COPY --from=runtime-deps /usr/src/app/systems/ppid/mcp-server/ ./systems/ppid/mcp-server/
COPY --from=builder /usr/src/app/systems/ppid/mcp-server/dist ./systems/ppid/mcp-server/dist
COPY --from=base /usr/src/app/packages/mcp-apps/dist ./packages/mcp-apps/dist
COPY --from=base /usr/src/app/packages/mcp-apps/package.json ./packages/mcp-apps/package.json
COPY --from=base /usr/src/app/systems/ppid/contracts ./systems/ppid/contracts

RUN groupadd --system appgroup \
 && useradd --system --uid 10001 --gid appgroup --create-home appuser

USER 10001:10001

EXPOSE 8001

HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8001/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "systems/ppid/mcp-server/dist/main.js"]
