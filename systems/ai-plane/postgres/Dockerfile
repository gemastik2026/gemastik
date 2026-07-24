FROM postgres:16.6-bookworm
ARG PGVECTOR_REF=159b79aaad5983fb7459c1e3df2897fbb2d11788
ARG AGE_REF=2db2f060c4c9265a14d40f007eb8c56febf31e4c
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl flex bison \
      libreadline-dev zlib1g-dev postgresql-server-dev-16 \
 && mkdir -p /usr/src/pgvector /usr/src/age \
 && curl -fsSL "https://github.com/pgvector/pgvector/archive/${PGVECTOR_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/src/pgvector \
 && make -C /usr/src/pgvector -j2 \
 && make -C /usr/src/pgvector install \
 && curl -fsSL "https://github.com/apache/age/archive/${AGE_REF}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/src/age \
 && make -C /usr/src/age -j2 PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config \
 && make -C /usr/src/age install PG_CONFIG=/usr/lib/postgresql/16/bin/pg_config \
 && rm -rf /usr/src/pgvector /usr/src/age /var/lib/apt/lists/* \
 && apt-get purge -y --auto-remove build-essential curl flex bison postgresql-server-dev-16
