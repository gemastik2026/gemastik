from pathlib import Path

import yaml

ROOT = Path(__file__).parents[2]


def test_compose_owns_exactly_five_services_and_one_loopback_port() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    assert compose["name"] == "faishal-gemastik-ai-plane"
    assert set(compose["services"]) == {
        "lightrag-adapter", "lightrag-postgres", "mineru",
        "vllm-reranker", "postgres-backup"
    }
    ports = {
        name: service.get("ports", [])
        for name, service in compose["services"].items()
        if service.get("ports")
    }
    assert ports == {"lightrag-adapter": ["127.0.0.1:9621:9621"]}
    assert compose["services"]["lightrag-adapter"]["extra_hosts"] == [
        "host.docker.internal:host-gateway"
    ]


def test_every_runtime_has_security_and_resource_bounds() -> None:
    compose = yaml.safe_load((ROOT / "compose.yml").read_text())
    for name, service in compose["services"].items():
        assert service["security_opt"] == ["no-new-privileges:true"]
        assert service["cap_drop"] == ["ALL"]
        assert service["read_only"] is True
        assert service["pids_limit"] > 0
        assert "mem_limit" in service
        assert "healthcheck" in service
