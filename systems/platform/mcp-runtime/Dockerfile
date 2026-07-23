FROM node:22-alpine AS development

WORKDIR /usr/src/app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/mcp-runtime/package.json systems/platform/mcp-runtime/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional

COPY systems/platform/mcp-runtime systems/platform/mcp-runtime
COPY contracts contracts

WORKDIR /usr/src/app/systems/platform/mcp-runtime

ENV NODE_ENV=development
CMD ["sh", "-c", "npm run dev --workspace @gemastik/platform-mcp-runtime"]

EXPOSE 3100


FROM node:22-alpine AS builder

WORKDIR /usr/src/app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/mcp-runtime/package.json systems/platform/mcp-runtime/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional

COPY systems/platform/mcp-runtime systems/platform/mcp-runtime
COPY contracts contracts

RUN npm run build --workspace @gemastik/platform-mcp-runtime


FROM node:22-alpine AS production

WORKDIR /usr/src/app

COPY --from=builder /usr/src/app/systems/platform/mcp-runtime/dist ./dist
COPY --from=builder /usr/src/app/systems/platform/mcp-runtime/package.json ./
COPY --from=builder /usr/src/app/contracts ./contracts
COPY --from=builder /usr/src/app/node_modules ./node_modules

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

USER 1001

EXPOSE 3100

ENV NODE_ENV=production

CMD ["node", "dist/index.js"]
