FROM node:22-alpine AS base

WORKDIR /usr/src/app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional


FROM base AS development

ENV NODE_ENV=development

COPY systems/platform/web/public systems/platform/web/public
COPY systems/platform/web/tsconfig.json systems/platform/web/
COPY systems/platform/web/next.config.ts systems/platform/web/
COPY systems/platform/web/postcss.config.mjs systems/platform/web/
COPY systems/platform/web/components.json systems/platform/web/
COPY systems/platform/web/eslint.config.mjs systems/platform/web/
COPY systems/platform/web/app systems/platform/web/app
COPY systems/platform/web/components systems/platform/web/components
COPY systems/platform/web/hooks systems/platform/web/hooks
COPY systems/platform/web/lib systems/platform/web/lib
COPY systems/platform/web/worker systems/platform/web/worker
COPY systems/platform/web/tests systems/platform/web/tests
COPY systems/platform/web/vitest.config.ts systems/platform/web/
COPY systems/platform/web/vitest.integration.config.ts systems/platform/web/
COPY systems/platform/web/vitest.acceptance.config.ts systems/platform/web/
COPY systems/platform/web/vitest.setup.ts systems/platform/web/
COPY systems/platform/web/playwright.config.ts systems/platform/web/
COPY systems/platform/web/scripts systems/platform/web/scripts
COPY systems/platform/web/supabase systems/platform/web/supabase
COPY systems/platform/web/proxy.ts systems/platform/web/
COPY systems/platform/web/atlassian.design.md systems/platform/web/

COPY contracts contracts
COPY .env.example .env.example

WORKDIR /usr/src/app/systems/platform/web
CMD ["sh", "-c", "npm install --legacy-peer-deps --include=optional && npm run dev --workspace @gemastik/platform-web -- --hostname 0.0.0.0"]

EXPOSE 3000


FROM base AS builder

COPY systems/platform/web systems/platform/web
COPY contracts contracts

WORKDIR /usr/src/app/systems/platform/web
RUN npm run build --workspace @gemastik/platform-web


FROM node:22-alpine AS production

WORKDIR /usr/src/app

COPY --from=builder /usr/src/app/systems/platform/web/.next/standalone ./
COPY --from=builder /usr/src/app/systems/platform/web/.next/static ./systems/platform/web/.next/static
COPY --from=builder /usr/src/app/systems/platform/web/public ./systems/platform/web/public
COPY --from=builder /usr/src/app/contracts ./contracts

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

USER 1001

EXPOSE 3000

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

CMD ["node", "systems/platform/web/server.js"]


FROM node:22-alpine AS worker

WORKDIR /usr/src/app

COPY --from=base /usr/src/app/node_modules ./node_modules
COPY systems/platform/web/worker worker
COPY systems/platform/web/lib lib
COPY systems/platform/web/supabase supabase
COPY systems/platform/web/tsconfig.json tsconfig.json
COPY contracts contracts

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

USER 1001

CMD ["./node_modules/.bin/tsx", "--conditions=react-server", "worker/knowledge-worker.ts"]


FROM node:22-alpine AS scraping-egress-proxy

WORKDIR /usr/src/app

COPY --from=base /usr/src/app/node_modules ./node_modules
COPY package.json ./
COPY systems/platform/web/package.json systems/platform/web/package.json
COPY systems/platform/web/tsconfig.json tsconfig.json
COPY systems/platform/web/tsconfig.json systems/platform/web/tsconfig.json
COPY systems/platform/web/lib systems/platform/web/lib
COPY systems/platform/web/lib lib
COPY systems/platform/web/worker systems/platform/web/worker

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

USER 1001

CMD ["./node_modules/.bin/tsx", "--conditions=react-server", "systems/platform/web/worker/scraping-egress-proxy.ts"]


