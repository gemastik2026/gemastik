FROM node:22-bookworm AS development

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY systems/dpmptsp/api/package.json systems/dpmptsp/api/

RUN npm ci --workspace @gemastik/dpmptsp-api --legacy-peer-deps --include=optional

COPY systems/dpmptsp/api systems/dpmptsp/api

WORKDIR /usr/src/app/systems/dpmptsp/api

ENV NODE_ENV=development

EXPOSE 8000

CMD ["sh", "-c", "npm run dev --workspace @gemastik/dpmptsp-api"]


FROM node:22-bookworm AS builder

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY systems/dpmptsp/api/package.json systems/dpmptsp/api/

RUN npm ci --workspace @gemastik/dpmptsp-api --legacy-peer-deps --include=optional

COPY systems/dpmptsp/api systems/dpmptsp/api

RUN npm run build --workspace @gemastik/dpmptsp-api


FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=builder /usr/src/app/package.json ./package.json
COPY --from=builder /usr/src/app/node_modules ./node_modules
COPY --from=builder /usr/src/app/systems/dpmptsp/api/package.json ./systems/dpmptsp/api/package.json
COPY --from=builder /usr/src/app/systems/dpmptsp/api/dist ./systems/dpmptsp/api/dist

RUN groupadd --system appgroup \
  && useradd --system --uid 10001 --gid appgroup --create-home appuser \
  && mkdir -p /data \
  && chown -R appuser:appgroup /usr/src/app /data

USER 10001:10001

EXPOSE 8000

CMD ["node", "systems/dpmptsp/api/dist/main.js"]
