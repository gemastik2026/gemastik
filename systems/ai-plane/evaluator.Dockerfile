FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419 AS builder
RUN apt-get update \
 && apt-get install -y --no-install-recommends libseccomp-dev \
 && rm -rf /var/lib/apt/lists/*
COPY sandbox-seccomp.json /opt/sandbox-seccomp.json
COPY scripts/compile-sandbox-seccomp.py /tmp/compile-sandbox-seccomp.py
RUN python3 /tmp/compile-sandbox-seccomp.py /opt/sandbox-seccomp.json /opt/sandbox-seccomp.bpf

FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419
ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap git \
 && rm -rf /var/lib/apt/lists/*
RUN addgroup --system --gid 10002 evaluator \
 && adduser --system --uid 10002 --ingroup evaluator --home /app evaluator
WORKDIR /app

COPY pyproject.toml /app/pyproject.toml
COPY requirements.lock /app/requirements.lock
COPY app /app/app
COPY tests /app/tests
COPY sandbox-seccomp.json /app/sandbox-seccomp.json
RUN pip install --constraint /app/requirements.lock -e ".[test]" \
 && apt-get purge -y --auto-remove git \
 && rm -rf /var/lib/apt/lists/*

COPY --from=builder /opt/sandbox-seccomp.bpf /opt/sandbox-seccomp.bpf

RUN sandbox_root=/opt/sandbox-root \
 && for bin in /usr/local/bin/python3 /usr/bin/bash; do \
      real="$(readlink -f "$bin")"; \
      [ -f "$real" ] || continue; \
      dir="$sandbox_root$(dirname "$bin")"; \
      mkdir -p "$dir"; \
      cp -pL "$bin" "$dir/"; \
    done \
 && for prog in /usr/local/bin/python3 /usr/bin/bash; do \
      real="$(readlink -f "$prog")"; \
      [ -f "$real" ] || continue; \
      ldd "$real" 2>/dev/null | grep -oP '/\S+' | sort -u; \
    done \
    | sort -u \
    | while read lib; do \
        [ -f "$lib" ] || continue; \
        dir="$sandbox_root$(dirname "$lib")"; \
        mkdir -p "$dir"; \
        cp -pL "$lib" "$dir/"; \
      done \
 && for mod in /usr/local/lib/python3.13/lib-dynload/*.so; do \
      [ -f "$mod" ] || continue; \
      ldd "$mod" 2>/dev/null | grep -oP '/\S+' | sort -u; \
    done \
    | sort -u \
    | while read lib; do \
        [ -f "$lib" ] || continue; \
        dir="$sandbox_root$(dirname "$lib")"; \
        mkdir -p "$dir"; \
        cp -pL "$lib" "$dir/"; \
      done \
 && ldconfig -r "$sandbox_root" 2>/dev/null || true; \
    for d in /etc /tmp /dev /proc /sys /usr/local/bin /usr/bin /usr/local/lib /skill /inputs /output; do \
      mkdir -p "$sandbox_root$d"; \
    done

USER 10002:10002
EXPOSE 9631
CMD ["uvicorn", "app.evaluator.main:create_evaluator_app", "--host", "0.0.0.0", "--port", "9631", "--factory"]
