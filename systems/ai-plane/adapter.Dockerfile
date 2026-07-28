FROM python:3.13.5-slim-bookworm@sha256:4c2cf9917bd1cbacc5e9b07320025bdb7cdf2df7b0ceaccb55e9dd7e30987419
ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends libmagic1 patch \
 && rm -rf /var/lib/apt/lists/*
RUN addgroup --system --gid 10001 adapter \
 && adduser --system --uid 10001 --ingroup adapter --home /app adapter
WORKDIR /app
COPY pyproject.toml /app/pyproject.toml
COPY requirements.lock /app/requirements.lock
COPY models.lock.json /app/models.lock.json
COPY app /app/app
RUN pip install --require-hashes -r /app/requirements.lock \
 && pip install --no-deps --no-build-isolation .
COPY patches/lightrag-1.5.4-mineru-http-client.patch /tmp/lightrag.patch
RUN python3 -c "import importlib.metadata as m; assert m.version('lightrag-hku') == '1.5.4'" \
 && patch --batch --forward --fuzz=0 -p1 -d /usr/local/lib/python3.13/site-packages < /tmp/lightrag.patch \
 && python3 -c "import inspect; from lightrag.parser.external.mineru.client import MinerURawClient; source=inspect.getsource(MinerURawClient._local_form_data); assert 'effort' in source and 'server_url' in source" \
 && apt-get purge -y --auto-remove patch \
 && rm -rf /var/lib/apt/lists/*
USER 10001:10001
EXPOSE 9621
CMD ["python3", "-c", "import uvicorn; uvicorn.run('app.main:create_app', factory=True, host='0.0.0.0', port=9621, access_log=False)"]
