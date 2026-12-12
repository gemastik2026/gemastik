FROM node:22-alpine AS base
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
COPY packages/mcp-apps/package.json packages/mcp-apps/
RUN npm ci --workspace @gemastik/dukcapil-mcp-server --legacy-peer-deps --include=optional
COPY packages/mcp-apps packages/mcp-apps
COPY systems/dukcapil/mcp-server systems/dukcapil/mcp-server
RUN npm run build --workspace @gemastik/mcp-apps \
 && npm run build --workspace @gemastik/dukcapil-mcp-server

FROM base AS development
WORKDIR /usr/src/app
ENV NODE_ENV=development
CMD ["npm", "run", "dev", "--workspace", "@gemastik/dukcapil-mcp-server"]
EXPOSE 8101

FROM node:22-alpine AS production
WORKDIR /usr/src/app/systems/dukcapil/mcp-server
COPY --from=base /usr/src/app/systems/dukcapil/mcp-server/dist ./dist
COPY --from=base /usr/src/app/systems/dukcapil/mcp-server/package.json ./
COPY --from=base /usr/src/app/node_modules /usr/src/app/node_modules
COPY --from=base /usr/src/app/packages/mcp-apps/dist ./packages/mcp-apps/dist
COPY --from=base /usr/src/app/packages/mcp-apps/package.json ./packages/mcp-apps/package.json
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER 1001
EXPOSE 8101
ENV NODE_ENV=production
CMD ["node", "dist/main.js"]
