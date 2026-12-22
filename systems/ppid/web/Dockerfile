FROM node:22-alpine AS dependencies

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.mjs scripts/ci/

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

FROM nginxinc/nginx-unprivileged:1.27-alpine AS production

USER 101

COPY --from=builder /app/systems/ppid/web/dist /usr/share/nginx/html
COPY systems/ppid/web/nginx.gateway.conf /etc/nginx/nginx.conf

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]

CMD ["nginx", "-g", "daemon off;"]
