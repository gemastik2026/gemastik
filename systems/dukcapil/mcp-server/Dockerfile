FROM node:22-alpine AS development
WORKDIR /usr/src/app
COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dukcapil/web/package.json systems/dukcapil/web/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY systems/dpmptsp/web/package.json systems/dpmptsp/web/
RUN npm ci --legacy-peer-deps --include=optional
COPY systems/dukcapil/mcp-server systems/dukcapil/mcp-server
WORKDIR /usr/src/app/systems/dukcapil/mcp-server
ENV NODE_ENV=development
CMD ["sh", "-c", "npm run dev --workspace @gemastik/dukcapil-mcp-server"]
EXPOSE 8101

FROM node:22-alpine AS builder
WORKDIR /usr/src/app
COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dukcapil/web/package.json systems/dukcapil/web/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY systems/dpmptsp/web/package.json systems/dpmptsp/web/
RUN npm ci --legacy-peer-deps --include=optional
COPY systems/dukcapil/mcp-server systems/dukcapil/mcp-server
RUN npm run build --workspace @gemastik/dukcapil-mcp-server

FROM node:22-alpine AS production
WORKDIR /usr/src/app/systems/dukcapil/mcp-server
COPY --from=builder /usr/src/app/systems/dukcapil/mcp-server/dist ./dist
COPY --from=builder /usr/src/app/systems/dukcapil/mcp-server/package.json ./
COPY --from=builder /usr/src/app/node_modules /usr/src/app/node_modules
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
USER 1001
EXPOSE 8101
ENV NODE_ENV=production
CMD ["node", "dist/index.js"]
