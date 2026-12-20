import os
import subprocess
import uuid

import pytest

pytestmark = pytest.mark.skipif(
    not os.getenv("AI_PLANE_TEST_DATABASE_CONTAINER"),
    reason="requires the isolated AI-plane PostgreSQL test container",
)


async def test_restore_preserves_pgvector_and_age() -> None:
    container = os.environ["AI_PLANE_TEST_DATABASE_CONTAINER"]
    assert container.startswith("quality-ai-")
    suffix = uuid.uuid4().hex
    source = f"qa_source_{suffix}"
    target = f"qa_restore_{suffix}"
    archive = f"/tmp/quality-{suffix}.dump"

    def docker(*args: str, check: bool = True) -> str:
        return subprocess.run(
            ["docker", "exec", container, *args],
            check=check,
            capture_output=True,
            text=True,
        ).stdout.strip()

    try:
        docker("createdb", "-U", "qa", source)
        docker("createdb", "-U", "qa", "-T", "template0", target)
        docker(
            "psql",
            "-U",
            "qa",
            "-d",
            source,
            "-v",
            "ON_ERROR_STOP=1",
            "-f",
            "/docker-entrypoint-initdb.d/001_ai_plane_control.sql",
        )
        docker(
            "psql",
            "-U",
            "qa",
            "-d",
            source,
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            "create table qa_vectors (embedding vector(3)); "
            "insert into qa_vectors values ('[1,2,3]'); "
            "load 'age'; select ag_catalog.create_graph('qa_restore_graph');",
        )
        docker("pg_dump", "-U", "qa", "-d", source, "-Fc", "-f", archive)
        docker("pg_restore", "-U", "qa", "-d", target, "--exit-on-error", archive)
        assert (
            docker(
                "psql", "-U", "qa", "-d", target, "-Atc", "select embedding::text from qa_vectors"
            )
            == "[1,2,3]"
        )
        assert (
            docker(
                "psql",
                "-U",
                "qa",
                "-d",
                target,
                "-Atc",
                "select name from ag_catalog.ag_graph where name='qa_restore_graph'",
            )
            == "qa_restore_graph"
        )
    finally:
        docker("dropdb", "-U", "qa", "--if-exists", target, check=False)
        docker("dropdb", "-U", "qa", "--if-exists", source, check=False)
        docker("rm", "-f", archive, check=False)
