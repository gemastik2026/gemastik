# Stage 1: Builder stage for dependency installation
FROM vllm/vllm-openai:v0.25.1@sha256:e4f88a835143cd22aee2397a26ec6bb80b3a4a6fe0c882bcbc63822904766089 AS builder

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

COPY requirements.lock /tmp/mineru-requirements.lock
RUN python3 -m pip install --break-system-packages --no-cache-dir --require-hashes --target=/opt/mineru-packages -r /tmp/mineru-requirements.lock

# Stage 2: Final inference and API runtime stage
FROM vllm/vllm-openai:v0.25.1@sha256:e4f88a835143cd22aee2397a26ec6bb80b3a4a6fe0c882bcbc63822904766089 AS runtime

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/mineru-packages/bin:${PATH}"

COPY --from=builder /opt/mineru-packages /opt/mineru-packages
RUN rm -rf /opt/mineru-packages/torch* /opt/mineru-packages/nvidia* \
           /opt/mineru-packages/triton* /opt/mineru-packages/torchvision* \
           /opt/mineru-packages/functorch* /opt/mineru-packages/torchgen \
    && cp -a /opt/mineru-packages /opt/mineru-runtime \
    && rm -rf /opt/mineru-runtime/transformers* \
              /opt/mineru-runtime/huggingface_hub* \
              /opt/mineru-runtime/tokenizers*
COPY mineru-api.json /etc/mineru/mineru-api.json
COPY inference_supervisor.py inference_health.py /opt/gemastik/
