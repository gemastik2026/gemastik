FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419 AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN sed -i \
      -e 's@^URIs: http://deb.debian.org/debian-security$@URIs: http://snapshot.debian.org/archive/debian-security/20261217T000000Z@' \
      -e 's@^URIs: http://deb.debian.org/debian$@URIs: http://snapshot.debian.org/archive/debian/20261217T000000Z@' \
      /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Check-Valid-Until=false update \
 && apt-get install -y --no-install-recommends patch=2.7.6-7+deb12u1 \
 && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /build

COPY pyproject.toml requirements.lock models.lock.json ./
RUN \
    awk '/^[[:alnum:]]/ {skip = /^(pytest|pytest-asyncio|ruff|iniconfig|pluggy)==/} !skip' requirements.lock > runtime.lock \
 && pip install --require-hashes -r runtime.lock \
 && pip check

COPY app ./app
RUN pip install --no-deps --no-build-isolation .

COPY patches/lightrag-1.5.5-mineru-http-client.patch /tmp/lightrag.patch
COPY patches/lightrag-1.5.5-postgres-age.patch /tmp/postgres-age.patch
RUN python3 -c "import importlib.metadata as m; assert m.version('lightrag-hku') == '1.5.5'" \
 && patch --batch --forward --fuzz=0 -p1 -d /opt/venv/lib/python3.13/site-packages < /tmp/lightrag.patch \
 && patch --batch --forward --fuzz=0 -p1 -d /opt/venv/lib/python3.13/site-packages < /tmp/postgres-age.patch \
 && python3 -c "import inspect; from lightrag.parser.external.mineru import client; payload=inspect.getsource(client.MinerURawClient._local_task_payload); local=inspect.getsource(client.MinerURawClient._download_local); module=inspect.getsource(client); assert '/v1/tasks' in local and 'client.put(' in local and 'output_formats' in payload and 'tier' in payload and 'ocr_mode' in payload and 'structured_content.json' in module"

FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419 AS runtime

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH"

RUN sed -i \
      -e 's@^URIs: http://deb.debian.org/debian-security$@URIs: http://snapshot.debian.org/archive/debian-security/20261217T000000Z@' \
      -e 's@^URIs: http://deb.debian.org/debian$@URIs: http://snapshot.debian.org/archive/debian/20261217T000000Z@' \
      /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Check-Valid-Until=false update \
 && apt-get install -y --no-install-recommends libmagic1=1:5.44-3 \
 && rm -rf /var/lib/apt/lists/*

RUN addgroup --system --gid 10001 adapter \
 && adduser --system --uid 10001 --ingroup adapter --home /app adapter

WORKDIR /app

COPY --from=builder /opt/venv /opt/venv
COPY --from=builder --chown=adapter:adapter /build/app /app/app
COPY --from=builder --chown=adapter:adapter /build/pyproject.toml /app/pyproject.toml
COPY --from=builder --chown=adapter:adapter /build/models.lock.json /app/models.lock.json

USER 10001:10001
EXPOSE 9621

HEALTHCHECK --interval=10s --timeout=3s --retries=12 \
  CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:9621/health', timeout=2)"]

CMD ["python3", "-c", "import uvicorn; uvicorn.run('app.main:create_app', factory=True, host='0.0.0.0', port=9621, access_log=False)"]
