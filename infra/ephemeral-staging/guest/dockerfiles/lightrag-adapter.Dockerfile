FROM python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN --mount=type=bind,from=offline,source=apt-trixie,target=/offline \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf 'deb [trusted=yes] file:/offline ./\n' > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends patch \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /build

COPY pyproject.toml requirements.lock models.lock.json ./
RUN --mount=type=bind,from=offline,source=wheels,target=/wheels \
    awk '/^[[:alnum:]]/ {skip = /^(pytest|pytest-asyncio|ruff|iniconfig|pluggy)==/} !skip' requirements.lock > runtime.lock \
 && pip install --no-index --find-links=/wheels --require-hashes -r runtime.lock \
 && pip check

COPY app ./app
RUN pip install --no-deps --no-build-isolation .

COPY patches/lightrag-1.5.5-mineru-http-client.patch /tmp/lightrag.patch
COPY patches/lightrag-1.5.5-postgres-age.patch /tmp/postgres-age.patch
RUN python3 -c "import importlib.metadata as m; assert m.version('lightrag-hku') == '1.5.5'" \
 && patch --batch --forward --fuzz=0 -p1 -d /opt/venv/lib/python3.13/site-packages < /tmp/lightrag.patch \
 && patch --batch --forward --fuzz=0 -p1 -d /opt/venv/lib/python3.13/site-packages < /tmp/postgres-age.patch \
 && python3 -c "import inspect; from lightrag.parser.external.mineru import client; payload=inspect.getsource(client.MinerURawClient._local_task_payload); local=inspect.getsource(client.MinerURawClient._download_local); module=inspect.getsource(client); assert '/v1/tasks' in local and 'client.put(' in local and 'output_formats' in payload and 'tier' in payload and 'ocr_mode' in payload and 'structured_content.json' in module"

FROM python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS runtime

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH"

RUN --mount=type=bind,from=offline,source=apt-trixie,target=/offline \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf 'deb [trusted=yes] file:/offline ./\n' > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends libmagic1 \
 && rm -rf /var/lib/apt/lists/* \
 && addgroup --system --gid 10001 adapter \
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
