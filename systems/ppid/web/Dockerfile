FROM node:22-alpine AS development

WORKDIR /app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/mcp-runtime/package.json systems/platform/mcp-runtime/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional

COPY systems/ppid/web systems/ppid/web

WORKDIR /app/systems/ppid/web

ENV VITE_API_PROXY_TARGET=http://ppid-api:8000

CMD ["sh", "-c", "npm run dev --workspace @gemastik/ppid-web -- --host 0.0.0.0"]

EXPOSE 5173


FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/mcp-runtime/package.json systems/platform/mcp-runtime/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional

COPY systems/ppid/web systems/ppid/web

RUN npm run build --workspace @gemastik/ppid-web


FROM nginxinc/nginx-unprivileged:1.27-alpine AS production

USER nginx

COPY --from=builder /app/systems/ppid/web/dist /usr/share/nginx/html
COPY systems/ppid/web/nginx.gateway.conf /etc/nginx/nginx.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
