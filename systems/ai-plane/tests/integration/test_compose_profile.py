import json
from pathlib import Path

import yaml

ROOT = Path(__file__).parents[2]


def test_compose_has_exactly_four_services() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["name"] == "faishal-gemastik-ai-plane"
    assert set(compose["services"]) == {
        "lightrag-adapter",
        "lightrag-postgres",
        "mineru-api",
        "ai-inference",
    }


def test_only_loopback_ports_are_exposed() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    ports = {
        name: service.get("ports", [])
        for name, service in compose["services"].items()
        if service.get("ports")
    }
    assert ports == {
        "lightrag-adapter": ["127.0.0.1:${AI_PLANE_ADAPTER_PORT:-9621}:9621"],
    }
    assert compose["services"]["lightrag-adapter"]["extra_hosts"] == [
        "host.docker.internal:host-gateway"
    ]


def test_mineru_api_uses_gpu_1_only() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    service = compose["services"]["mineru-api"]
    environment = service["environment"]

    assert service["runtime"] == "nvidia"
    assert service["gpus"] == [{"driver": "nvidia", "device_ids": ["1"], "capabilities": ["gpu"]}]
    assert environment["CUDA_VISIBLE_DEVICES"] == "0"
    assert environment["MINERU_DEVICE_MODE"] == "cuda"


def test_ai_inference_uses_gpu_1() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["services"]["ai-inference"]["gpus"][0]["device_ids"] == ["1"]


def test_mineru_api_and_ai_inference_share_image() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert (
        compose["services"]["mineru-api"]["image"] == compose["services"]["ai-inference"]["image"]
    )


def test_network_membership() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    networks = {
        name: set(service.get("networks", [])) for name, service in compose["services"].items()
    }
    assert networks == {
        "lightrag-adapter": {"storage", "documents", "inference", "ollama-egress"},
        "lightrag-postgres": {"storage"},
        "mineru-api": {"documents"},
        "ai-inference": {"inference"},
    }


def test_lightrag_adapter_ollama_egress_is_not_internal() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["networks"]["ollama-egress"]["internal"] is False
    assert set(compose["services"]["lightrag-adapter"]["networks"]) == {
        "storage",
        "documents",
        "inference",
        "ollama-egress",
    }


def test_mineru_api_does_not_mount_vlm_or_reranker() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    vols = compose["services"]["mineru-api"].get("volumes", [])
    vol_str = "\n".join(vols)
    assert "mineru-vlm" not in vol_str
    assert "bge-reranker" not in vol_str


def test_mineru_api_output_is_writable_for_service_uid() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    tmpfs = compose["services"]["mineru-api"].get("tmpfs", [])
    output_mounts = [mount for mount in tmpfs if mount.startswith("/var/lib/mineru/output:")]

    assert len(output_mounts) == 1
    assert "uid=${AI_PLANE_UID}" in output_mounts[0]
    assert "gid=${AI_PLANE_GID}" in output_mounts[0]


def test_mineru_api_mounts_locked_torch_pipeline_snapshot() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    lock = json.loads((ROOT / "models.lock.json").read_text())
    volumes = compose["services"]["mineru-api"].get("volumes", [])
    pipeline_volume = next(
        volume
        for volume in volumes
        if ":/models/mineru-pipeline/MinerU-4_models_torch:ro" in volume
    )
    revision = lock["mineru"]["opendatalab/MinerU-4_models_torch"]

    assert (
        f"/data/models/mineru-pipeline/snapshots/{revision}:/models/mineru-pipeline/MinerU-4_models_torch:ro"
        in pipeline_volume
    )


def test_mineru_api_runs_basic_torch_gpu_profile() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    service = compose["services"]["mineru-api"]
    command = service["command"]
    environment = service["environment"]
    tmpfs = service["tmpfs"]

    assert service["entrypoint"] == ["python3", "/opt/gemastik/mineru_gpu_check.py"]
    assert command[command.index("--tier") + 1] == "basic"
    assert command[command.index("--concurrency") + 1] == "1"
    assert command[command.index("--upload-dir") + 1] == "/var/lib/mineru/output"
    assert "--disable-image-analysis" in command
    assert "--allow-public-http-client" not in command
    assert environment["MINERU_CONFIG"] == "/etc/mineru/mineru-api.json"
    assert environment["MINERU_MODEL_SOURCE"] == "local"
    assert environment["MINERU_DEVICE_MODE"] == "cuda"
    assert environment["CUDA_VISIBLE_DEVICES"] == "0"
    assert "MINERU_TOOLS_CONFIG_JSON" not in environment
    assert "MINERU_API_OUTPUT_ROOT" not in environment
    assert "8000/v1/health" in " ".join(service["healthcheck"]["test"])
    model_tmpfs = next(mount for mount in tmpfs if mount.startswith("/models/mineru-pipeline:"))
    assert "uid=${AI_PLANE_UID}" in model_tmpfs
    assert "gid=${AI_PLANE_GID}" in model_tmpfs
    assert service["mem_limit"] == "8g"
    assert service["pids_limit"] == 1024


def test_mineru_api_config_selects_locked_torch_cuda_models() -> None:
    config = json.loads((ROOT / "mineru/mineru-api.json").read_text())

    assert config["model"]["base_dir"] == "/models/mineru-pipeline"
    assert config["model"]["source"] == "local"
    assert config["model"]["small_backend"] == "torch"
    assert "onnx_device" not in config["model"]


def test_mineru_parser_and_vllm_use_separate_python_dependency_views() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    parser_env = compose["services"]["mineru-api"]["environment"]
    vllm_env = compose["services"]["ai-inference"]["environment"]

    assert parser_env["PYTHONPATH"] == "/opt/mineru-packages"
    assert vllm_env["PYTHONPATH"] == "/opt/mineru-runtime"


def test_lightrag_adapter_disables_mineru_vlm_paths() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    environment = compose["services"]["lightrag-adapter"]["environment"]

    assert environment["MINERU_LOCAL_BACKEND"] == "pipeline"
    assert environment["MINERU_LOCAL_IMAGE_ANALYSIS"] == "false"
    assert environment["VLM_PROCESS_ENABLE"] == "false"
    assert "MINERU_HYBRID_EFFORT" not in environment
    assert "MINERU_LOCAL_SERVER_URL" not in environment


def test_ai_inference_runs_only_reranker_without_mineru_vlm_mount() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    service = compose["services"]["ai-inference"]
    volumes = "\n".join(service.get("volumes", []))
    healthcheck = " ".join(service["healthcheck"]["test"])

    assert "mineru-vlm" not in volumes
    assert "bge-reranker-v2-m3" in volumes
    assert "30000" not in healthcheck
    assert "8001/health" in healthcheck


def test_ai_inference_overrides_embedded_supervisor_without_rebuilding_mineru() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    volumes = compose["services"]["ai-inference"].get("volumes", [])

    assert "./mineru/inference_supervisor.py:/opt/gemastik/inference_supervisor.py:ro" in volumes
    assert "./mineru/inference_health.py:/opt/gemastik/inference_health.py:ro" in volumes


def test_every_runtime_has_security_and_resource_bounds() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    for service in compose["services"].values():
        assert "no-new-privileges:true" in service["security_opt"]
        assert service["cap_drop"] == ["ALL"]
        assert service["read_only"] is True
        assert service["pids_limit"] > 0
        assert "mem_limit" in service
        assert "healthcheck" in service
