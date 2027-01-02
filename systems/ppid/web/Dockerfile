FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS dependencies

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/patch-playwright-test.ts scripts/ci/

COPY systems/ppid/web/package.json systems/ppid/web/

RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace @gemastik/ppid-web --legacy-peer-deps --include=optional --prefer-offline --no-audit --no-fund

FROM dependencies AS development

COPY systems/ppid/web systems/ppid/web

WORKDIR /app/systems/ppid/web

ENV VITE_API_PROXY_TARGET=http://ppid-api:8000

CMD ["sh", "-c", "npm run dev --workspace @gemastik/ppid-web -- --host 0.0.0.0"]

EXPOSE 5173

FROM development AS builder
WORKDIR /app
RUN npm run build --workspace @gemastik/ppid-web

FROM nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03 AS production

USER 101

COPY --from=builder /app/systems/ppid/web/dist /usr/share/nginx/html
COPY systems/ppid/web/nginx.gateway.conf /etc/nginx/nginx.conf

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]

CMD ["nginx", "-g", "daemon off;"]
