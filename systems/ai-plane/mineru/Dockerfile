FROM vllm/vllm-openai:v0.35.0@sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56 AS dependencies

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN --mount=type=bind,source=requirements.lock,target=/tmp/requirements.lock \
    --mount=type=cache,target=/root/.cache/pip \
    python3 -m pip uninstall -y --break-system-packages lmcache pytest \
 && awk '/^[[:alnum:]]/ { name = $1; sub(/\[.*$/, "", name); sub(/==.*$/, "", name); skip = (name ~ /^(torch|torchvision|triton|nvidia-[[:alnum:]-]+|cuda-[[:alnum:]-]+)$/) } !skip' \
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

RUN groupadd --system --gid 10001 ai-plane \
 && useradd --system --uid 10001 --gid ai-plane --home-dir /tmp --shell /usr/sbin/nologin ai-plane
ENV USER=ai-plane LOGNAME=ai-plane
ENV PATH="/opt/mineru-packages/bin:${PATH}"

FROM dependencies AS runtime

COPY mineru-api.json /etc/mineru/mineru-api.json
COPY inference_supervisor.py inference_health.py mineru_gpu_check.py /opt/gemastik/

ARG AI_PLANE_RELEASE_SHA=unknown
LABEL org.opencontainers.image.revision="${AI_PLANE_RELEASE_SHA}" \
      org.opencontainers.image.source="https://github.com/faishal/gemastik"

USER 10001:10001
HEALTHCHECK --interval=20s --timeout=5s --retries=30 \
  CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/v1/health', timeout=2)"]
