import asyncio
import hashlib
import json
import uuid
from dataclasses import dataclass
from pathlib import Path

from app.contracts import DerivativeInfo


@dataclass(frozen=True)
class ConvertedOffice:
    body: bytes
    info: DerivativeInfo


OFFICE_TYPES = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
}


class OfficeConverter:
    def __init__(
        self,
        working_dir: Path,
        converter_dir: Path,
        poll_interval: float = 1.0,
        max_polls: int = 300,
    ) -> None:
        self.working_dir = working_dir
        self.converter_dir = converter_dir
        self.poll_interval = poll_interval
        self.max_polls = max_polls

    async def convert(self, body: bytes, input_filename: str) -> ConvertedOffice:
        job_id = uuid.uuid4().hex
        job_dir = self.converter_dir / job_id
        input_dir = job_dir / "input"

        await asyncio.to_thread(input_dir.mkdir, parents=True, exist_ok=True)
        input_path = input_dir / input_filename
        await asyncio.to_thread(input_path.write_bytes, body)

        request = {"input_filename": input_filename}
        await asyncio.to_thread(
            lambda: (job_dir / "request.json").write_text(json.dumps(request))
        )

        for _ in range(self.max_polls):
            await asyncio.sleep(self.poll_interval)
            result_file = job_dir / "result.json"
            pdf_dir = job_dir / "output"
            if result_file.exists() and pdf_dir.exists():
                pdfs = [p for p in pdf_dir.iterdir() if p.suffix == ".pdf"]
                if pdfs:
                    result = json.loads(result_file.read_text())
                    if result.get("ok"):
                        pdf_bytes = pdfs[0].read_bytes()
                        checksum = hashlib.sha256(pdf_bytes).hexdigest()
                        info = DerivativeInfo(
                            mediaType="application/pdf",
                            contentChecksum=checksum,
                            byteSize=len(pdf_bytes),
                        )
                        return ConvertedOffice(body=pdf_bytes, info=info)
                    raise RuntimeError("Office conversion failed")
                break

        raise TimeoutError("Office conversion timed out")
