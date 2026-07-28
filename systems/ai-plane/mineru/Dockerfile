FROM vllm/vllm-openai:v0.25.1@sha256:e4f88a835143cd22aee2397a26ec6bb80b3a4a6fe0c882bcbc63822904766089
ARG AI_PLANE_RELEASE_SHA=unknown
LABEL com.gemastik.project="ai-plane" \
      org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"
COPY requirements.lock /tmp/mineru-requirements.lock
RUN python3 -m pip install --require-hashes -r /tmp/mineru-requirements.lock
COPY mineru-api.json /etc/mineru/mineru-api.json
COPY inference_supervisor.py inference_health.py /opt/gemastik/
