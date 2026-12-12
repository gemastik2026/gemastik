FROM node:22-bookworm-slim AS base

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY packages/mcp-apps/package.json packages/mcp-apps/

RUN npm ci --workspace @gemastik/ppid-mcp-server --legacy-peer-deps --include=optional

COPY packages/mcp-apps packages/mcp-apps
COPY systems/ppid/mcp-server systems/ppid/mcp-server
COPY systems/ppid/contracts systems/ppid/contracts
COPY contracts contracts

RUN npm run build --workspace @gemastik/mcp-apps \
 && npm run build --workspace @gemastik/ppid-mcp-server


FROM base AS development

ENV NODE_ENV=development

WORKDIR /usr/src/app

EXPOSE 8001

CMD ["npm", "run", "dev", "--workspace", "@gemastik/ppid-mcp-server"]


FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=base /usr/src/app/node_modules ./node_modules
COPY --from=base /usr/src/app/package.json ./package.json
COPY --from=base /usr/src/app/systems/ppid/mcp-server/package.json ./systems/ppid/mcp-server/package.json
COPY --from=base /usr/src/app/systems/ppid/mcp-server/dist ./systems/ppid/mcp-server/dist
COPY --from=base /usr/src/app/packages/mcp-apps/dist ./packages/mcp-apps/dist
COPY --from=base /usr/src/app/packages/mcp-apps/package.json ./packages/mcp-apps/package.json
COPY --from=base /usr/src/app/systems/ppid/contracts ./systems/ppid/contracts
COPY --from=base /usr/src/app/contracts ./contracts

RUN groupadd --system appgroup \
 && useradd --system --uid 10001 --gid appgroup --create-home appuser \
 && chown -R appuser:appgroup /usr/src/app

USER 10001:10001

WORKDIR /usr/src/app

EXPOSE 8001

CMD ["node", "systems/ppid/mcp-server/dist/main.js"]
