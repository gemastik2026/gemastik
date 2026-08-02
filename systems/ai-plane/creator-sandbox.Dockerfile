# Stage 1: Builder — compile the seccomp BPF filter
FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419 AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends libseccomp-dev \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build
COPY scripts/compile-creator-sandbox-seccomp.py ./scripts/
COPY creator-sandbox-seccomp.json ./creator-sandbox-seccomp.json
# creator-sandbox-seccomp.json is the INNER bubblewrap child filter: it is
# compiled to sandbox-seccomp.bpf and loaded with `bwrap --seccomp`, so it
# applies only to the sandboxed child process. Its default action is
# KILL_PROCESS, meaning any syscall outside the allow list kills the child.
# accept4 (not accept) is listed because the child runs on x86-64, which has
# no accept syscall - glibc always issues accept4.
RUN python3 scripts/compile-creator-sandbox-seccomp.py \
      /build/creator-sandbox-seccomp.json /build/sandbox-seccomp.bpf

# Stage 2: Minimal Runtime stage
FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419 AS runtime

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bubblewrap libseccomp2 nodejs \
 && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir \
    "fastapi==0.140.0" \
    "uvicorn==0.35.0" \
    "pydantic==2.11.7"

# Build the minimal read-only sandbox root: python3, node, bash and their
# shared libraries are copied in instead of binding the host root. The
# container's own FastAPI stack is never exposed to the child. Mountpoint
# directories for the binds bwrap sets up (/skill, /inputs, /output, /proc,
# /dev) must pre-exist here because the root is read-only once mounted.
RUN set -eux; \
  mkdir -p /opt/sandbox-root; \
  copy_runtime() { \
    bin="$1"; \
    mkdir -p "/opt/sandbox-root/$(dirname "$bin")"; \
    cp -aL "$bin" "/opt/sandbox-root$bin"; \
    for lib in $(ldd "$bin" | awk 'NF==4 && $2=="=>" && $3 ~ /^\// {print $3}'); do \
      mkdir -p "/opt/sandbox-root/$(dirname "$lib")"; \
      cp -aL "$lib" "/opt/sandbox-root$lib"; \
    done; \
    ldline=$(ldd "$bin" | awk 'NF==2 && $1 ~ /^\// {print $1}'); \
    if [ -n "$ldline" ]; then \
      mkdir -p "/opt/sandbox-root/$(dirname "$ldline")"; \
      cp -aL "$ldline" "/opt/sandbox-root$ldline"; \
    fi; \
  }; \
  copy_runtime /usr/local/bin/python3.13; \
  cp -aL /usr/local/bin/python3 /opt/sandbox-root/usr/local/bin/python3; \
  mkdir -p /opt/sandbox-root/usr/local/lib; \
  cp -a /usr/local/lib/python3.13 /opt/sandbox-root/usr/local/lib/python3.13; \
  cp -aL /usr/local/lib/libpython3.13.so.1.0 /opt/sandbox-root/usr/local/lib/libpython3.13.so.1.0 || true; \
  mkdir -p /opt/sandbox-root/usr/lib/x86_64-linux-gnu; \
  cp -aL /usr/local/lib/libpython3.13.so.1.0 /opt/sandbox-root/usr/lib/x86_64-linux-gnu/libpython3.13.so.1.0 || true; \
  for so in /opt/sandbox-root/usr/local/lib/python3.13/lib-dynload/*.so; do \
    for lib in $(ldd "$so" | awk 'NF==4 && $2=="=>" && $3 ~ /^\// {print $3}'); do \
      mkdir -p "/opt/sandbox-root/$(dirname "$lib")"; \
      cp -aL "$lib" "/opt/sandbox-root$lib"; \
    done; \
  done; \
  copy_runtime /usr/bin/node; \
  mkdir -p /opt/sandbox-root/usr/local/bin; \
  cp -aL /usr/bin/node /opt/sandbox-root/usr/local/bin/node; \
  mkdir -p /opt/sandbox-root/usr/share; \
  cp -a /usr/share/nodejs /opt/sandbox-root/usr/share/nodejs; \
  copy_runtime /usr/bin/bash; \
  if [ -x /bin/bash ] && [ ! -e /opt/sandbox-root/bin/bash ]; then \
    mkdir -p /opt/sandbox-root/bin; \
    cp -aL /bin/bash /opt/sandbox-root/bin/bash; \
  fi; \
  mkdir -p /opt/sandbox-root/skill /opt/sandbox-root/inputs \
    /opt/sandbox-root/output /opt/sandbox-root/proc /opt/sandbox-root/dev

RUN addgroup --system --gid 10002 sandbox \
 && adduser --system --uid 10002 --ingroup sandbox --home /opt sandbox

WORKDIR /app
# The compiled inner-child BPF filter and its JSON source are both copied so
# the child profile can be reloaded and traced at runtime.
COPY --from=builder /build/sandbox-seccomp.bpf /opt/sandbox-seccomp.bpf
COPY --from=builder /build/creator-sandbox-seccomp.json /opt/creator-sandbox-seccomp.json
COPY --from=builder /build/scripts/compile-creator-sandbox-seccomp.py /opt/scripts/compile-creator-sandbox-seccomp.py
COPY --chown=sandbox:sandbox app /app/app

USER 10002:10002
EXPOSE 9631

CMD ["python3", "-c", "import uvicorn; uvicorn.run('app.creator_sandbox.main:create_app', factory=True, host='0.0.0.0', port=9631, access_log=False)"]
