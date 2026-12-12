# Build and test the shared MCP Apps workspace in isolation.
FROM node:22-bookworm-slim AS build

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY packages/mcp-apps/package.json packages/mcp-apps/

RUN npm ci --workspace @gemastik/mcp-apps --legacy-peer-deps --include=optional

COPY packages/mcp-apps packages/mcp-apps

RUN npm run build:ui --workspace @gemastik/mcp-apps \
 && npm run build --workspace @gemastik/mcp-apps \
 && npm run test --workspace @gemastik/mcp-apps

FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app
ENV NODE_ENV=production

COPY --from=build /usr/src/app/package.json ./package.json
COPY --from=build /usr/src/app/node_modules ./node_modules
COPY --from=build /usr/src/app/packages/mcp-apps/package.json ./packages/mcp-apps/package.json
COPY --from=build /usr/src/app/packages/mcp-apps/dist ./packages/mcp-apps/dist

CMD ["node", "-e", "console.log('mcp-apps build image ready')"]
