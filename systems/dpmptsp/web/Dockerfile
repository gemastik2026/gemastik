FROM node:22-alpine AS development
WORKDIR /app
COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dukcapil/web/package.json systems/dukcapil/web/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY systems/dpmptsp/web/package.json systems/dpmptsp/web/
RUN npm ci --legacy-peer-deps --include=optional
COPY systems/dpmptsp/web systems/dpmptsp/web
WORKDIR /app/systems/dpmptsp/web
ENV VITE_API_PROXY_TARGET=http://dpmptsp-api:8000
CMD ["sh", "-c", "npm run dev --workspace @gemastik/dpmptsp-web -- --host 0.0.0.0"]
EXPOSE 5174

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/
COPY systems/dukcapil/mcp-server/package.json systems/dukcapil/mcp-server/
COPY systems/dukcapil/web/package.json systems/dukcapil/web/
COPY systems/dpmptsp/mcp-server/package.json systems/dpmptsp/mcp-server/
COPY systems/dpmptsp/web/package.json systems/dpmptsp/web/
RUN npm ci --legacy-peer-deps --include=optional
COPY systems/dpmptsp/web systems/dpmptsp/web
RUN npm run build --workspace @gemastik/dpmptsp-web

FROM nginxinc/nginx-unprivileged:1.27-alpine AS production
USER nginx
COPY --from=builder /app/systems/dpmptsp/web/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
