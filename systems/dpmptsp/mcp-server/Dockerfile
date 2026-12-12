FROM node:22-alpine AS development
WORKDIR /usr/src/app
COPY package.json package-lock.json ./
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY packages/mcp-apps/package.json packages/mcp-apps/
RUN npm ci --workspace @gemastik/dpmptsp-mcp-server --legacy-peer-deps --include=optional
COPY packages/mcp-apps packages/mcp-apps
RUN npm run build --workspace @gemastik/mcp-apps
COPY systems/dpmptsp/mcp-server systems/dpmptsp/mcp-server
WORKDIR /usr/src/app/systems/dpmptsp/mcp-server
ENV NODE_ENV=development
CMD ["sh", "-c", "npm run dev --workspace @gemastik/dpmptsp-mcp-server"]
EXPOSE 8201

FROM node:22-alpine AS builder
WORKDIR /usr/src/app
COPY package.json package-lock.json ./
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY packages/mcp-apps/package.json packages/mcp-apps/
RUN npm ci --workspace @gemastik/dpmptsp-mcp-server --legacy-peer-deps --include=optional
COPY packages/mcp-apps packages/mcp-apps
COPY systems/dpmptsp/mcp-server systems/dpmptsp/mcp-server
RUN npm run build --workspace @gemastik/mcp-apps \
 && npm run build --workspace @gemastik/dpmptsp-mcp-server

FROM node:22-alpine AS production
WORKDIR /usr/src/app/systems/dpmptsp/mcp-server
COPY --from=builder /usr/src/app/systems/dpmptsp/mcp-server/dist ./dist
COPY --from=builder /usr/src/app/systems/dpmptsp/mcp-server/package.json ./
COPY --from=builder /usr/src/app/node_modules /usr/src/app/node_modules
COPY --from=builder /usr/src/app/packages/mcp-apps/dist /usr/src/app/packages/mcp-apps/dist
COPY --from=builder /usr/src/app/packages/mcp-apps/package.json /usr/src/app/packages/mcp-apps/package.json
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER 1001
EXPOSE 8201
ENV NODE_ENV=production
CMD ["node", "dist/main.js"]
