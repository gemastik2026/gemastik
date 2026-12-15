FROM node:22-bookworm-slim AS base

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/api/package.json systems/platform/api/
COPY systems/ppid/api/package.json systems/ppid/api/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/api/package.json systems/dukcapil/api/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dpmptsp/api/package.json systems/dpmptsp/api/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/

RUN npm ci --workspace @gemastik/dukcapil-api --legacy-peer-deps --include=optional

COPY systems/dukcapil/api systems/dukcapil/api

RUN npm run build --workspace @gemastik/dukcapil-api


FROM base AS development

ENV NODE_ENV=development
EXPOSE 8000
CMD ["npm", "run", "dev", "--workspace", "@gemastik/dukcapil-api"]


FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=base /usr/src/app/node_modules ./node_modules
# The workspace pins better-sqlite3 12.x while the monorepo root carries 13.x.
# TypeORM resolves the driver from the root node_modules, so expose the pinned
# workspace copy there in the production image.
COPY --from=base /usr/src/app/systems/dukcapil/api/node_modules/better-sqlite3 ./node_modules/better-sqlite3
COPY --from=base /usr/src/app/systems/dukcapil/api/node_modules ./systems/dukcapil/api/node_modules
COPY --from=base /usr/src/app/package.json ./package.json
COPY --from=base /usr/src/app/systems/dukcapil/api/package.json ./systems/dukcapil/api/package.json
COPY --from=base /usr/src/app/systems/dukcapil/api/dist ./systems/dukcapil/api/dist

RUN groupadd --system appgroup \
  && useradd --system --uid 10001 --gid appgroup --create-home appuser \
  && mkdir -p /data \
  && chown -R appuser:appgroup /usr/src/app /data

USER 10001:10001

EXPOSE 8000

CMD ["node", "systems/dukcapil/api/dist/main.js"]
