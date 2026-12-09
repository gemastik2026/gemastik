FROM python:3.12-slim AS development

WORKDIR /app
COPY systems/dpmptsp/api/requirements.txt systems/dpmptsp/api/requirements-dev.txt ./
RUN pip install --no-cache-dir -r requirements-dev.txt
COPY systems/dpmptsp/api ./
ENV PYTHONPATH=/app
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]
EXPOSE 8000

FROM python:3.12-slim AS production

WORKDIR /app
COPY systems/dpmptsp/api/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
  && addgroup --system appgroup \
  && adduser --system --uid 10001 --ingroup appgroup appuser
COPY systems/dpmptsp/api/app ./app
COPY systems/dpmptsp/api/alembic.ini ./alembic.ini
COPY systems/dpmptsp/api/alembic ./alembic
ENV PYTHONPATH=/app
RUN mkdir -p /data && chown appuser:appgroup /data
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
