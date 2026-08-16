FROM node:22-alpine AS base

# bubblewrap (bwrap) launches the isolated Creator shell sandbox. It is
# installed in the base stage for the development web stage (and builder,
# which inherits it) and added again in the production stage. The worker
# stage intentionally does not carry it.
RUN apk add --no-cache bubblewrap 'util-linux=2.42.1-r0' \
 && command -v prlimit \
 && command -v taskset

WORKDIR /usr/src/app

COPY package.json package-lock.json ./

COPY systems/platform/web/package.json systems/platform/web/
COPY systems/ppid/mcp-server/package.json systems/ppid/mcp-server/
COPY systems/ppid/web/package.json systems/ppid/web/

RUN npm ci --legacy-peer-deps --include=optional


# creator-shell-runtime: pinned Debian Bookworm stage that apt-installs the
# fixed runtime toolchain, compiles the inner seccomp BPF filter (fail-hard),
# and assembles /opt/creator-runtime. Defined before the web stages so they can
# COPY --from it. Give it its own target name so it can be built quickly in
# isolation for verification.
#
# Deployment prerequisite: the web stages launch the sandbox with bwrap, which
# requires the Docker host / daemon seccomp profile to permit unprivileged user
# namespaces (see systems/platform/compose.yml hardening). When that is absent
# the executor fails closed with CREATOR_SHELL_UNAVAILABLE.
FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419 AS creator-shell-runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bubblewrap libseccomp2 libseccomp-dev \
      bash nodejs python3 \
      coreutils findutils sed diffutils \
 && rm -rf /var/lib/apt/lists/*

# creator-runtime/seccomp.json is the INNER bubblewrap child filter: it is
# compiled to /opt/creator-shell-seccomp.bpf and loaded with `bwrap --seccomp`,
# so it applies only to the sandboxed child process. Default action is
# KILL_PROCESS: any syscall outside the allow list kills the child.
COPY systems/platform/web/creator-runtime/seccomp.json /opt/creator-shell-seccomp.json
COPY systems/platform/web/scripts/compile-creator-shell-seccomp.py /opt/scripts/compile-creator-shell-seccomp.py
RUN python3 /opt/scripts/compile-creator-shell-seccomp.py \
      /opt/creator-shell-seccomp.json /opt/creator-shell-seccomp.bpf

# Assemble the deterministic read-only sandbox root. Each binary is copied
# with its dynamic libraries and loader; Python stdlib, Node module files,
# and C.UTF-8 locale data are copied whole. Mountpoint directories for the
# bwrap binds (/workspace, /tmp, /proc, /dev) must pre-exist because the root
# is read-only once mounted.
RUN set -eux; \
  mkdir -p /opt/creator-runtime; \
  copy_runtime() { \
    bin="$1"; \
    mkdir -p "/opt/creator-runtime/$(dirname "$bin")"; \
    cp -aL "$bin" "/opt/creator-runtime$bin"; \
    lddout=$(ldd "$bin" 2>&1 || true); \
    if printf '%s\n' "$lddout" | grep -q "not found"; then \
      echo "FATAL: unresolved shared library dependencies for $bin:" >&2; \
      printf '%s\n' "$lddout" | grep "not found" >&2; \
      exit 1; \
    fi; \
    for lib in $(printf '%s\n' "$lddout" | awk 'NF==4 && $2=="=>" && $3 ~ /^\// {print $3}'); do \
      mkdir -p "/opt/creator-runtime/$(dirname "$lib")"; \
      cp -aL "$lib" "/opt/creator-runtime$lib"; \
    done; \
    ldline=$(printf '%s\n' "$lddout" | awk 'NF==2 && $1 ~ /^\// {print $1}'); \
    if [ -n "$ldline" ]; then \
      mkdir -p "/opt/creator-runtime/$(dirname "$ldline")"; \
      cp -aL "$ldline" "/opt/creator-runtime$ldline"; \
    fi; \
  }; \
  copy_runtime /usr/bin/bash; \
  copy_runtime /bin/bash; \
  copy_runtime /usr/bin/node; \
  copy_runtime /usr/local/bin/python3.13; \
  mkdir -p /opt/creator-runtime/usr/local/bin; \
  cp -aL /usr/local/bin/python3 /opt/creator-runtime/usr/local/bin/python3; \
  mkdir -p /opt/creator-runtime/usr/local/lib; \
  cp -aL /usr/local/lib/libpython3.13.so.1.0 /opt/creator-runtime/usr/local/lib/libpython3.13.so.1.0; \
  cp -a /usr/local/lib/python3.13 /opt/creator-runtime/usr/local/lib/python3.13; \
  python3 -m pip install --no-cache-dir --only-binary=:all: --target /opt/creator-runtime/usr/local/lib/python3.13/site-packages PyYAML==6.0.2; \
  # tkinter is a GUI stdlib module whose libtk8.6/libtcl8.6 are not shipped in
  # the slim base; it is excluded so every copied module is self-contained.
  rm -f /opt/creator-runtime/usr/local/lib/python3.13/lib-dynload/_tkinter*.so; \
  for so in /opt/creator-runtime/usr/local/lib/python3.13/lib-dynload/*.so; do \
    sodeps=$(ldd "$so" 2>&1 || true); \
    if printf '%s\n' "$sodeps" | grep -q "not found"; then \
      echo "FATAL: unresolved shared library dependencies for $so:" >&2; \
      printf '%s\n' "$sodeps" | grep "not found" >&2; \
      exit 1; \
    fi; \
    for lib in $(printf '%s\n' "$sodeps" | awk 'NF==4 && $2=="=>" && $3 ~ /^\// {print $3}'); do \
      mkdir -p "/opt/creator-runtime/$(dirname "$lib")"; \
      cp -aL "$lib" "/opt/creator-runtime$lib"; \
    done; \
  done; \
  for util in cat ls env getent mkdir rm cp mv touch echo grep find sed sort wc head tail cut tr diff; do \
    if [ -x "/usr/bin/$util" ]; then copy_runtime "/usr/bin/$util"; fi; \
  done; \
  mkdir -p /opt/creator-runtime/usr/share; \
  cp -a /usr/share/nodejs /opt/creator-runtime/usr/share/nodejs; \
  mkdir -p /opt/creator-runtime/usr/lib/x86_64-linux-gnu /opt/creator-runtime/etc; \
  cp -a /usr/lib/locale /opt/creator-runtime/usr/lib/locale; \
  cp -a /usr/lib/x86_64-linux-gnu/gconv /opt/creator-runtime/usr/lib/x86_64-linux-gnu/gconv; \
  cp -a /etc/nsswitch.conf /opt/creator-runtime/etc/nsswitch.conf; \
  mkdir -p /opt/creator-runtime/proc /opt/creator-runtime/dev /opt/creator-runtime/tmp /opt/creator-runtime/workspace /opt/creator-runtime/opt/skill-creator-toolkit


FROM base AS development

# The Creator shell sandbox requires bubblewrap plus unprivileged user
# namespaces and seccomp on the Docker host / Compose service (no docker
# socket and no shared Creator volume are mounted; see systems/platform/
# compose.yml hardening).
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

# Official OpenAI Skill Creator toolkit. It is a server-only, read-only asset
# mounted into the Bubblewrap child; it is never exposed as a browser bundle or
# copied into a user's Skill package.
COPY skills-reference/openai-skill-creator /opt/skill-creator-toolkit

# Deterministic inner root for the isolated Creator shell: assembled on
# Debian Bookworm (glibc) so bash/node/python run from /opt/creator-runtime.
# No application source, .env files, keys, or docker sockets are copied in.
COPY --from=creator-shell-runtime /opt/creator-runtime /opt/creator-runtime
COPY --from=creator-shell-runtime /opt/creator-shell-seccomp.bpf /opt/creator-shell-seccomp.bpf
COPY --from=creator-shell-runtime /opt/creator-shell-seccomp.json /opt/creator-shell-seccomp.json

# Bubblewrap relies on an unprivileged user namespace. Keep the development
# web process non-root so the inner Creator shell can create that namespace;
# make the copied app tree writable for Next's dev cache and npm install.
RUN mkdir -p /usr/src/app/systems/platform/web/.next \
 && chown -R 1000:1000 /usr/src/app
USER 1000:1000

WORKDIR /usr/src/app/systems/platform/web
CMD ["sh", "-c", "npm install --legacy-peer-deps --include=optional && npm run dev --workspace @gemastik/platform-web -- --hostname 0.0.0.0"]

EXPOSE 3000


FROM base AS builder

COPY systems/platform/web systems/platform/web
COPY contracts contracts
COPY skills-reference/openai-skill-creator skills-reference/openai-skill-creator

WORKDIR /usr/src/app/systems/platform/web
RUN npm run build --workspace @gemastik/platform-web


FROM node:22-alpine AS production

# Same Creator shell runtime requirement as development: bubblewrap plus
# unprivileged user namespaces and seccomp on the host / Compose service.
RUN apk add --no-cache bubblewrap 'util-linux=2.42.1-r0' \
 && command -v prlimit \
 && command -v taskset

WORKDIR /usr/src/app

COPY --from=builder /usr/src/app/systems/platform/web/.next/standalone ./
COPY --from=builder /usr/src/app/systems/platform/web/.next/static ./systems/platform/web/.next/static
COPY --from=builder /usr/src/app/systems/platform/web/public ./systems/platform/web/public
COPY --from=builder /usr/src/app/contracts ./contracts

COPY --from=builder /usr/src/app/skills-reference/openai-skill-creator /opt/skill-creator-toolkit

COPY --from=creator-shell-runtime /opt/creator-runtime /opt/creator-runtime
COPY --from=creator-shell-runtime /opt/creator-shell-seccomp.bpf /opt/creator-shell-seccomp.bpf
COPY --from=creator-shell-runtime /opt/creator-shell-seccomp.json /opt/creator-shell-seccomp.json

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
