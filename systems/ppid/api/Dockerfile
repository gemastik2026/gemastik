FROM node:22-bookworm-slim AS base

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
COPY systems/ppid/api/package.json systems/ppid/api/

RUN npm ci --workspace @gemastik/ppid-api --legacy-peer-deps --include=optional

COPY systems/ppid/api systems/ppid/api

RUN npm run build --workspace @gemastik/ppid-api


FROM base AS development

ENV NODE_ENV=development

WORKDIR /usr/src/app

EXPOSE 8000

CMD ["npm", "run", "dev", "--workspace", "@gemastik/ppid-api"]


FROM node:22-bookworm-slim AS production

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY --from=base /usr/src/app/node_modules ./node_modules
COPY --from=base /usr/src/app/package.json ./package.json
COPY --from=base /usr/src/app/systems/ppid/api/package.json ./systems/ppid/api/package.json
COPY --from=base /usr/src/app/systems/ppid/api/dist ./systems/ppid/api/dist

RUN groupadd --system appgroup \
 && useradd --system --uid 10001 --gid appgroup --create-home appuser \
 && mkdir -p /app/uploads \
 && chown -R appuser:appgroup /usr/src/app /app/uploads

USER 10001:10001

WORKDIR /usr/src/app

EXPOSE 8000

CMD ["node", "systems/ppid/api/dist/main.js"]
