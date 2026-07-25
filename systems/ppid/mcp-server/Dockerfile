FROM node:22-alpine AS development

WORKDIR /usr/src/app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional

COPY systems/ppid/mcp-server systems/ppid/mcp-server
COPY systems/ppid/contracts systems/ppid/contracts
COPY contracts/ppid-mcp-v2.json contracts/ppid-mcp-v2.json

WORKDIR /usr/src/app/systems/ppid/mcp-server

ENV NODE_ENV=development
CMD ["sh", "-c", "npm run dev --workspace @gemastik/ppid-mcp-server"]

EXPOSE 8001


FROM node:22-alpine AS builder

WORKDIR /usr/src/app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional

COPY systems/ppid/mcp-server systems/ppid/mcp-server
COPY systems/ppid/contracts systems/ppid/contracts
COPY contracts/ppid-mcp-v2.json contracts/ppid-mcp-v2.json

RUN npm run build --workspace @gemastik/ppid-mcp-server


FROM node:22-alpine AS production

WORKDIR /usr/src/app/systems/ppid/mcp-server

COPY --from=builder /usr/src/app/systems/ppid/mcp-server/dist ./dist
COPY --from=builder /usr/src/app/systems/ppid/mcp-server/package.json ./
COPY --from=builder /usr/src/app/contracts /usr/src/app/contracts
COPY --from=builder /usr/src/app/systems/ppid/contracts /usr/src/app/systems/ppid/contracts
COPY --from=builder /usr/src/app/node_modules ./node_modules

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

USER 1001

EXPOSE 8001

ENV NODE_ENV=production

CMD ["node", "dist/index.js"]
