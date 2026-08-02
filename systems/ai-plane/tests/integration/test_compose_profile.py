from pathlib import Path

import yaml

ROOT = Path(__file__).parents[2]


def test_compose_has_exactly_five_services() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["name"] == "faishal-gemastik-ai-plane"
    assert set(compose["services"]) == {
        "lightrag-adapter", "lightrag-postgres", "mineru-api", "ai-inference",
        "creator-sandbox",
    }


def test_only_loopback_ports_are_exposed() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    ports = {
        name: service.get("ports", [])
        for name, service in compose["services"].items()
        if service.get("ports")
    }
    assert ports == {
        "lightrag-adapter": ["127.0.0.1:9621:9621"],
        "creator-sandbox": ["127.0.0.1:9631:9631"],
    }
    assert compose["services"]["lightrag-adapter"]["extra_hosts"] == [
        "host.docker.internal:host-gateway"
    ]


def test_creator_sandbox_has_no_volumes_or_extra_hosts() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    service = compose["services"]["creator-sandbox"]
    assert "volumes" not in service
    assert "extra_hosts" not in service
    assert service["environment"] == {
        "CREATOR_SANDBOX_TOKEN": "${CREATOR_SANDBOX_TOKEN:?CREATOR_SANDBOX_TOKEN required}"
    }
    assert service["image"] == "gemastik/creator-sandbox:${AI_PLANE_RELEASE_SHA:?AI_PLANE_RELEASE_SHA required}"


def test_mineru_api_has_no_gpu() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert "gpus" not in compose["services"]["mineru-api"]


def test_ai_inference_uses_gpu_1() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["services"]["ai-inference"]["gpus"][0]["device_ids"] == ["1"]


def test_mineru_api_and_ai_inference_share_image() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["services"]["mineru-api"]["image"] == compose["services"]["ai-inference"]["image"]


def test_network_membership() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    networks = {
        name: set(service.get("networks", []))
        for name, service in compose["services"].items()
    }
    assert networks == {
        "lightrag-adapter": {"storage", "documents", "inference"},
        "lightrag-postgres": {"storage"},
        "mineru-api": {"documents", "inference"},
        "ai-inference": {"inference"},
        "creator-sandbox": {"creator-sandbox-control"},
    }
    assert compose["networks"]["creator-sandbox-control"] == {"internal": True}


def test_creator_sandbox_is_isolated_on_the_control_network() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    members = [
        name
        for name, service in compose["services"].items()
        if "creator-sandbox-control" in service.get("networks", [])
    ]
    assert members == ["creator-sandbox"]


def test_mineru_api_does_not_mount_vlm_or_reranker() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    vols = compose["services"]["mineru-api"].get("volumes", [])
    vol_str = "\n".join(vols)
    assert "mineru-vlm" not in vol_str
    assert "bge-reranker" not in vol_str


def test_creator_sandbox_overrides_default_seccomp_for_user_namespaces() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    security_opt = compose["services"]["creator-sandbox"]["security_opt"]
    assert security_opt == [
        "no-new-privileges:true",
        "seccomp:creator-sandbox-docker-seccomp.json",
    ]


def test_every_runtime_has_security_and_resource_bounds() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    for name, service in compose["services"].items():
        assert "no-new-privileges:true" in service["security_opt"]
        assert service["cap_drop"] == ["ALL"]
        assert service["read_only"] is True
        assert service["pids_limit"] > 0
        assert "mem_limit" in service
        assert "healthcheck" in service
