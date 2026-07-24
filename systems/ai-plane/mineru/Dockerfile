FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu24.04
ARG MINERU_REF=0dfc9460cd9ab693b9af60ae3fbffd7bc111b062
ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git python3 python3-pip libgl1 libglib2.0-0 libxcb1 libsm6 libxrender1 libxext6 libgomp1 \
 && pip3 install --break-system-packages \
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
