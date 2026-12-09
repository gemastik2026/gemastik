FROM python:3.13-slim AS development

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY systems/ppid/api/requirements.txt ./
COPY systems/ppid/api/requirements-dev.txt ./

RUN python -m pip install --no-cache-dir --upgrade "pip==25.2" \
 && pip install -r requirements-dev.txt

COPY systems/ppid/api/app ./app
COPY systems/ppid/api/alembic.ini ./
COPY systems/ppid/api/alembic ./alembic
COPY systems/ppid/api/scripts ./scripts
COPY systems/ppid/api/tests ./tests
COPY systems/ppid/contracts /app/contracts

ENV PPID_INTEGRATION_CONTRACT_PATH=/app/contracts/ppid-integration-v1.json

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]


FROM python:3.13-slim AS production

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN groupadd --system appuser && useradd --system --uid 10001 --gid appuser --create-home appuser

COPY systems/ppid/api/requirements.txt ./

RUN python -m pip install --no-cache-dir --upgrade "pip==25.2" \
 && pip install -r requirements.txt

COPY systems/ppid/api/app ./app
COPY systems/ppid/api/alembic.ini ./
COPY systems/ppid/api/alembic ./alembic
COPY systems/ppid/api/scripts ./scripts

RUN mkdir -p /app/uploads && chown -R appuser:appuser /app

USER 10001:10001

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
