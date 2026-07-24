import asyncio

import pytest

from app.admission import AdmissionController, AdmissionRejected


@pytest.mark.asyncio
async def test_only_five_queries_run_and_sixth_gets_retry_after() -> None:
    admission = AdmissionController(query_limit=5, ingestion_limit=1)
    all_entered = asyncio.Event()
    release = asyncio.Event()
    count = 0
    count_lock = asyncio.Lock()

    async def query() -> None:
        nonlocal count
        async with admission.query():
            async with count_lock:
                count += 1
                if count == 5:
                    all_entered.set()
            await release.wait()

    tasks = [asyncio.create_task(query()) for _ in range(5)]
    await all_entered.wait()
    with pytest.raises(AdmissionRejected) as rejected:
        async with admission.query():
            pass
    assert rejected.value.retry_after == 2
    release.set()
    await asyncio.gather(*tasks)


@pytest.mark.asyncio
async def test_waiting_query_prevents_new_ingestion_admission() -> None:
    admission = AdmissionController(query_limit=1, ingestion_limit=1)
    async with admission.query():
        with pytest.raises(AdmissionRejected):
            async with admission.ingestion():
                pass
