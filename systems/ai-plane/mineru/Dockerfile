FROM vllm/vllm-openai:v0.25.1@sha256:e4f88a835143cd22aee2397a26ec6bb80b3a4a6fe0c882bcbc63822904766089 AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN --mount=type=bind,source=requirements.lock,target=/tmp/requirements.lock \
    --mount=type=cache,target=/root/.cache/pip \
    python3 -m pip uninstall -y --break-system-packages lmcache pytest \
 && awk '/^[[:alnum:]]/ {skip = /^(torch|torchvision|triton|nvidia-[[:alnum:]-]+)==/} !skip' \
        /tmp/requirements.lock > /tmp/mineru-requirements.lock \
 && python3 -m pip install --break-system-packages --no-deps --no-compile --require-hashes \
        --target=/opt/mineru-packages -r /tmp/mineru-requirements.lock \
 && cp -al /opt/mineru-packages /opt/mineru-runtime \
 && rm -rf /opt/mineru-runtime/transformers* \
           /opt/mineru-runtime/huggingface_hub* \
           /opt/mineru-runtime/tokenizers* \
 && for app_path in /opt/mineru-packages /opt/mineru-runtime; do \
      PYTHONPATH="$app_path" python3 -c 'import importlib.util, sys; leaked = [name for name in ("pytest", "_pytest", "playwright") if importlib.util.find_spec(name) is not None]; sys.exit(f"Dependensi pengujian ditemukan untuk {sys.argv[1]}: {leaked}") if leaked else None' "$app_path" || exit 1; \
    done \
 && rm -f /tmp/mineru-requirements.lock

ENV USER=ai-plane LOGNAME=ai-plane
ENV PATH="/opt/mineru-packages/bin:${PATH}"

COPY mineru-api.json /etc/mineru/mineru-api.json
COPY inference_supervisor.py inference_health.py /opt/gemastik/

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"
