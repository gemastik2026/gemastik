import re
from pathlib import Path
from typing import Literal, NotRequired, TypedDict, overload

import yaml
from pydantic import TypeAdapter

ROOT = Path(__file__).resolve().parents[2]


class ComposeInclude(TypedDict):
    path: str


class PrimaryCompose(TypedDict):
    include: list[ComposeInclude]


class LoggingConfig(TypedDict):
    driver: str
    options: dict[str, str]


class HealthcheckConfig(TypedDict):
    test: list[str]


class FirecrawlService(TypedDict):
    image: str
    cpus: float
    mem_limit: str
    pids_limit: int
    tmpfs: list[str]
    logging: LoggingConfig
    healthcheck: HealthcheckConfig
    command: NotRequired[list[str]]
    ports: NotRequired[list[str]]
    environment: NotRequired[dict[str, str]]
    volumes: NotRequired[list[str]]


class FirecrawlCompose(TypedDict):
    services: dict[str, FirecrawlService]


class LockImage(TypedDict):
    reference: str
    compressedBytes: int
    unpackedBytes: int


class ImagesLock(TypedDict):
    images: dict[str, LockImage]


FIRECRAWL = {
    "firecrawl-api",
    "firecrawl-playwright",
    "firecrawl-redis",
    "firecrawl-rabbitmq",
    "firecrawl-postgres",
}
DIGEST = re.compile(r"^[^@\s]+@sha256:[a-f0-9]{64}$")


@overload
def load(name: Literal["compose.yml"]) -> PrimaryCompose:
    pass


@overload
def load(name: Literal["compose.firecrawl.yml"]) -> FirecrawlCompose:
    pass


@overload
def load(name: Literal["firecrawl/images.lock.json"]) -> ImagesLock:
    pass


def load(name: str) -> PrimaryCompose | FirecrawlCompose | ImagesLock:
    data = yaml.safe_load((ROOT / name).read_text())
    if name == "compose.yml":
        return TypeAdapter(PrimaryCompose).validate_python(data)
    if name == "compose.firecrawl.yml":
        return TypeAdapter(FirecrawlCompose).validate_python(data)
    return TypeAdapter(ImagesLock).validate_python(data)


def test_primary_compose_includes_firecrawl_module() -> None:
    compose = load("compose.yml")
    assert {"path": "compose.firecrawl.yml"} in compose["include"]


def test_production_firecrawl_is_exactly_five_digest_pinned_services() -> None:
    compose = load("compose.firecrawl.yml")
    lock = load("firecrawl/images.lock.json")
    assert set(compose["services"]) == FIRECRAWL
    assert all(DIGEST.fullmatch(service["image"]) for service in compose["services"].values())
    assert {name: service["image"] for name, service in compose["services"].items()} == {
        name: image["reference"] for name, image in lock["images"].items()
    }
    assert compose["services"]["firecrawl-api"]["command"] == [
        "node",
        "dist/src/harness.js",
        "--start-docker",
    ]


def test_only_api_publishes_loopback_port_and_no_proxy_bypass_exists() -> None:
    compose = load("compose.firecrawl.yml")
    assert compose["services"]["firecrawl-api"]["ports"] == [
        "127.0.0.1:${FIRECRAWL_HOST_PORT:-3002}:3002"
    ]
    for name, service in compose["services"].items():
        if name != "firecrawl-api":
            assert service.get("ports", []) == []
        environment = service.get("environment", {})
        assert not {"PROXY_SERVER", "PROXY_USERNAME", "PROXY_PASSWORD", "DISABLE_BLOCKLIST"} & set(
            environment
        )


def test_runtime_limits_health_logging_and_persistence_are_bounded() -> None:
    compose = load("compose.firecrawl.yml")
    for service in compose["services"].values():
        assert service["cpus"]
        assert service["mem_limit"]
        assert service["pids_limit"]
        assert service["tmpfs"]
        assert service["logging"]["options"]["max-size"]
        assert service["logging"]["options"]["max-file"]
        assert service["healthcheck"]["test"]
    postgres_mounts = compose["services"]["firecrawl-postgres"]["volumes"]
    assert "${AI_PLANE_HOME}/data/firecrawl-postgres:/var/lib/postgresql/data" in postgres_mounts
    assert compose["services"]["firecrawl-redis"]["tmpfs"] == ["/data:size=256m"]
    assert any(
        "/var/lib/rabbitmq" in item for item in compose["services"]["firecrawl-rabbitmq"]["tmpfs"]
    )
    assert sum(float(service["cpus"]) for service in compose["services"].values()) == 4.75
    api_environment = compose["services"]["firecrawl-api"]["environment"]
    assert api_environment["CRAWL_CONCURRENT_REQUESTS"] == "4"
    assert api_environment["MAX_CONCURRENT_JOBS"] == "2"
    assert api_environment["BROWSER_POOL_SIZE"] == "2"
