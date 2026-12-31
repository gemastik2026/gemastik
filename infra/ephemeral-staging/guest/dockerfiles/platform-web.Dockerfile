FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
ENV npm_config_offline=true npm_config_audit=false npm_config_fund=false NEXT_TELEMETRY_DISABLED=1

WORKDIR /usr/src/app

COPY package.json package-lock.json tsconfig.base.json ./
COPY scripts/ci/patch-vendor-types.ts scripts/ci/
COPY systems/platform/web/package.json systems/platform/web/

RUN --mount=type=bind,from=offline,source=npm,target=/root/.npm,rw \
    npm ci --workspace @gemastik/platform-web --include=optional --offline --no-audit --no-fund

FROM base AS development

ENV NODE_ENV=development

COPY --chown=1000:1000 systems/platform/web systems/platform/web
COPY .env.example .env.example

RUN mkdir -p /usr/src/app/systems/platform/web/.next \
 && chown 1000:1000 /usr/src/app/systems/platform/web /usr/src/app/systems/platform/web/.next
USER 1000:1000

WORKDIR /usr/src/app/systems/platform/web
CMD ["npm", "run", "dev", "--workspace", "@gemastik/platform-web", "--", "--hostname", "0.0.0.0"]

EXPOSE 3000

FROM base AS builder

COPY systems/platform/web systems/platform/web

WORKDIR /usr/src/app/systems/platform/web
ENV API_INTERNAL_URL=http://platform-api:4000
RUN --mount=type=bind,from=offline,source=fonts,target=/fonts \
    NEXT_FONT_GOOGLE_MOCKED_RESPONSES=/fonts/google-fonts.json npm run build --workspace @gemastik/platform-web

FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS production

RUN --mount=type=bind,from=offline,source=apt-bookworm,target=/offline \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf 'deb [trusted=yes] file:/offline ./\n' > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends wget \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

COPY --from=builder /usr/src/app/systems/platform/web/.next/standalone ./
COPY --from=builder /usr/src/app/systems/platform/web/.next/static ./systems/platform/web/.next/static
COPY --from=builder /usr/src/app/systems/platform/web/public ./systems/platform/web/public

RUN groupadd --system appgroup \
 && useradd --system --uid 1001 --gid appgroup --create-home appuser

USER 1001

EXPOSE 3000

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

HEALTHCHECK --interval=10s --timeout=5s --retries=12 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3000/api/health"]

CMD ["node", "systems/platform/web/server.js"]
