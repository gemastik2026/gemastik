FROM postgres:16.16-bookworm@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa AS builder

ARG PGVECTOR_REF=159b79aaad5983fb7459c1e3df2897fbb2d11788
ARG AGE_REF=2db2f060c4c9265a14d40f007eb8c56febf31e4c

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN --mount=type=bind,from=offline,source=apt-bookworm,target=/offline \
    rm -f /etc/apt/sources.list /etc/apt/sources.list.d/* \
 && printf 'deb [trusted=yes] file:/offline ./\n' > /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends build-essential ca-certificates flex bison libreadline-dev zlib1g-dev postgresql-server-dev-16 \
 && rm -rf /var/lib/apt/lists/*

RUN --mount=type=bind,from=offline,source=archives,target=/archives \
    mkdir -p /usr/src/pgvector /usr/src/age \
 && tar -xzf /archives/pgvector.tar.gz --strip-components=1 -C /usr/src/pgvector \
 && make -C /usr/src/pgvector -j2 \
 && make -C /usr/src/pgvector install \
 && tar -xzf /archives/age.tar.gz --strip-components=1 -C /usr/src/age \
 && make -C /usr/src/age -j2 PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config \
 && make -C /usr/src/age install PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config

FROM postgres:16.16-bookworm@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa AS runtime

ARG AI_PLANE_RELEASE_SHA=unknown
ARG PGVECTOR_REF=159b79aaad5983fb7459c1e3df2897fbb2d11788
ARG AGE_REF=2db2f060c4c9265a14d40f007eb8c56febf31e4c

LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik" \
      org.opencontainers.image.pgvector-revision="${PGVECTOR_REF}" \
      org.opencontainers.image.age-revision="${AGE_REF}"

COPY --from=builder /usr/lib/postgresql/16/lib/vector.so /usr/lib/postgresql/16/lib/vector.so
COPY --from=builder /usr/lib/postgresql/16/lib/age.so /usr/lib/postgresql/16/lib/age.so
COPY --from=builder /usr/share/postgresql/16/extension/vector* /usr/share/postgresql/16/extension/
COPY --from=builder /usr/share/postgresql/16/extension/age* /usr/share/postgresql/16/extension/

USER 999:999

HEALTHCHECK --interval=10s --timeout=3s --retries=20 \
  CMD ["sh", "-c", "exec pg_isready -U \"$POSTGRES_USER\" -d \"$POSTGRES_DATABASE\""]
