FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04@sha256:ac55d124da4882b497f732d8dfd9a702d5447a5f29d08d56da6f64f0a1eb34bc
ARG AI_PLANE_RELEASE_SHA=unknown
ARG MINERU_REF=0dfc9460cd9ab693b9af60ae3fbffd7bc111b062
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik" \
      org.opencontainers.image.mineru-revision="${MINERU_REF}"
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1
COPY requirements.lock /tmp/mineru-requirements.lock
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git python3 python3-dev python3-pip build-essential libgl1 libglib2.0-0 libxcb1 libsm6 libxrender1 libxext6 libgomp1 \
 && pip3 install --break-system-packages --constraint /tmp/mineru-requirements.lock \
      "mineru[core] @ git+https://github.com/opendatalab/MinerU.git@${MINERU_REF}" \
 && apt-get purge -y --auto-remove git \
 && rm -rf /var/lib/apt/lists/*
COPY mineru.json /etc/mineru/mineru.json
RUN useradd --system --uid 10002 --home /var/lib/mineru mineru \
 && mkdir -p /var/lib/mineru /models \
 && chown -R mineru:mineru /var/lib/mineru
WORKDIR /var/lib/mineru
USER 10002:10002
EXPOSE 8000
CMD ["mineru-api", "--host", "0.0.0.0", "--port", "8000"]
