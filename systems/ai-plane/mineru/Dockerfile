FROM vllm/vllm-openai:v0.25.1@sha256:e4f88a835143cd22aee2397a26ec6bb80b3a4a6fe0c882bcbc63822904766089 AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# vLLM supplies the GPU stack. Skip those complete pip-compile records,
# including their hash continuations, before downloading any wheels.
RUN --mount=type=bind,source=requirements.lock,target=/tmp/requirements.lock \
    --mount=type=cache,target=/root/.cache/pip \
    awk '/^[[:alnum:]]/ {skip = /^(torch|torchvision|triton|nvidia-[[:alnum:]-]+)==/} !skip' \
        /tmp/requirements.lock > /tmp/mineru-requirements.lock \
 && python3 -m pip install --break-system-packages --no-deps --no-compile --require-hashes \
        --target=/opt/mineru-packages -r /tmp/mineru-requirements.lock \
 && cp -al /opt/mineru-packages /opt/mineru-runtime \
 && rm -rf /opt/mineru-runtime/transformers* \
           /opt/mineru-runtime/huggingface_hub* \
           /opt/mineru-runtime/tokenizers* /tmp/mineru-requirements.lock

# The API runs under a host UID without an entry in /etc/passwd.
ENV USER=ai-plane LOGNAME=ai-plane
ENV PATH="/opt/mineru-packages/bin:${PATH}"

COPY mineru-api.json /etc/mineru/mineru-api.json
COPY inference_supervisor.py inference_health.py /opt/gemastik/

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"
