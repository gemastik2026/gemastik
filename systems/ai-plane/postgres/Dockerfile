FROM postgres:16.6-bookworm@sha256:557fea37a744d5f4c8faab304b0a90858b53ab119735a88c131fd19dab802f36 AS builder

ARG PGVECTOR_REF=159b79aaad5983fb7459c1e3df2897fbb2d11788
ARG AGE_REF=2db2f060c4c9265a14d40f007eb8c56febf31e4c

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

RUN sed -i \
      -e 's@^URIs: http://deb.debian.org/debian-security$@URIs: http://snapshot.debian.org/archive/debian-security/20261217T000000Z@' \
      -e 's@^URIs: http://deb.debian.org/debian$@URIs: http://snapshot.debian.org/archive/debian/20261217T000000Z@' \
      /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Check-Valid-Until=false update \
 && apt-get install -y --no-install-recommends ca-certificates=20250419~deb12u2 \
 && echo 'deb [signed-by=/usr/local/share/keyrings/postgres.gpg.asc] https://apt-archive.postgresql.org/pub/repos/apt/ bookworm-pgdg-archive main' > /etc/apt/sources.list.d/pgdg-archive.list \
 && apt-get -o Acquire::Check-Valid-Until=false update \
 && apt-get install -y --no-install-recommends \
      build-essential=12.9 curl=7.88.1-10+deb12u15 flex=2.6.4-8.2 bison=2:3.8.2+dfsg-1+b1 \
      libreadline-dev=8.2-1.3 zlib1g-dev=1:1.2.13.dfsg-1+deb12u1 postgresql-server-dev-16="${PG_VERSION}" \
 && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /usr/src/pgvector /usr/src/age \
 && curl -fsSL "https://github.com/pgvector/pgvector/archive/${PGVECTOR_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/src/pgvector \
 && make -C /usr/src/pgvector -j2 \
 && make -C /usr/src/pgvector install \
 && curl -fsSL "https://github.com/apache/age/archive/${AGE_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/src/age \
 && make -C /usr/src/age -j2 PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config \
 && make -C /usr/src/age install PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config

FROM postgres:16.6-bookworm@sha256:557fea37a744d5f4c8faab304b0a90858b53ab119735a88c131fd19dab802f36 AS runtime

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
