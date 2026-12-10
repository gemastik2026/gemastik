FROM node:22-alpine AS development
WORKDIR /app
COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/api/package.json systems/platform/api/
COPY systems/ppid/api/package.json systems/ppid/api/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/api/package.json systems/dukcapil/api/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dukcapil/web/package.json systems/dukcapil/web/
COPY systems/dpmptsp/api/package.json systems/dpmptsp/api/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY systems/dpmptsp/web/package.json systems/dpmptsp/web/
RUN npm ci --workspace @gemastik/dukcapil-web --legacy-peer-deps --include=optional
COPY systems/dukcapil/web systems/dukcapil/web
WORKDIR /app/systems/dukcapil/web
ENV VITE_API_PROXY_TARGET=http://dukcapil-api:8000
CMD ["sh", "-c", "npm run dev --workspace @gemastik/dukcapil-web -- --host 0.0.0.0"]
EXPOSE 5173

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/platform/api/package.json systems/platform/api/
COPY systems/ppid/api/package.json systems/ppid/api/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/api/package.json systems/dukcapil/api/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dukcapil/web/package.json systems/dukcapil/web/
COPY systems/dpmptsp/api/package.json systems/dpmptsp/api/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY systems/dpmptsp/web/package.json systems/dpmptsp/web/
RUN npm ci --workspace @gemastik/dukcapil-web --legacy-peer-deps --include=optional
COPY systems/dukcapil/web systems/dukcapil/web
RUN npm run build --workspace @gemastik/dukcapil-web

FROM nginxinc/nginx-unprivileged:1.27-alpine AS production
USER 101
COPY --from=builder /app/systems/dukcapil/web/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
