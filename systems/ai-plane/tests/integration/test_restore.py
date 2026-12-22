import asyncio
import os
import shutil
import tempfile
import uuid
from pathlib import Path


async def test_restore_preserves_pgvector_and_age() -> None:
    container = os.environ["AI_PLANE_TEST_DATABASE_CONTAINER"]
    assert container.startswith("quality-ai-")
    suffix = uuid.uuid4().hex
    source = f"qa_source_{suffix}"
    target = f"qa_restore_{suffix}"
    archive = str(Path(tempfile.gettempdir()) / f"quality-{suffix}.dump")
    executable = shutil.which("docker")
    assert executable is not None

    async def docker(*args: str, check: bool = True) -> str:
        process = await asyncio.create_subprocess_exec(
            executable,
            "exec",
            container,
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, stderr = await process.communicate()
        if check and process.returncode != 0:
            raise RuntimeError(stderr.decode("utf-8", errors="replace"))
        return stdout.decode("utf-8", errors="replace").strip()

    try:
        await docker("createdb", "-U", "qa", source)
        await docker("createdb", "-U", "qa", "-T", "template0", target)
        await docker(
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
        await docker(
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
        await docker("pg_dump", "-U", "qa", "-d", source, "-Fc", "-f", archive)
        await docker("pg_restore", "-U", "qa", "-d", target, "--exit-on-error", archive)
        assert (
            await docker(
                "psql", "-U", "qa", "-d", target, "-Atc", "select embedding::text from qa_vectors"
            )
            == "[1,2,3]"
        )
        assert (
            await docker(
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
        await docker("dropdb", "-U", "qa", "--if-exists", target, check=False)
        await docker("dropdb", "-U", "qa", "--if-exists", source, check=False)
        await docker("rm", "-f", archive, check=False)
