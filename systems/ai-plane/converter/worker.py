import json
import subprocess
import sys
from pathlib import Path


WORK = Path("/work")


def process(job_dir: Path) -> None:
    request = json.loads((job_dir / "request.json").read_text())
    input_path = job_dir / "input" / request["input_filename"]
    output_dir = job_dir / "output"
    output_dir.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            "libreoffice",
            "--headless",
            "--nologo",
            "--nofirststartwizard",
            "--convert-to",
            "pdf",
            "--outdir",
            str(output_dir),
            str(input_path),
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    pdfs = list(output_dir.glob("*.pdf"))
    if result.returncode != 0 or not pdfs:
        (job_dir / "result.json").write_text(
            json.dumps({"ok": False, "stderr": result.stderr, "stdout": result.stdout})
        )
    else:
        pdf = pdfs[0]
        (job_dir / "result.json").write_text(
            json.dumps({
                "ok": True,
                "checksum": pdf.read_bytes().hex() if len(pdf.read_bytes()) > 0 else "",
            })
        )


import time


def main() -> None:
    while True:
        try:
            for job_dir in sorted(WORK.iterdir()):
                if not job_dir.is_dir():
                    continue
                request_file = job_dir / "request.json"
                result_file = job_dir / "result.json"
                if request_file.exists() and result_file.exists():
                    continue
                if request_file.exists():
                    process(job_dir)
        except Exception:
            pass
        time.sleep(1)


if __name__ == "__main__":
    main()
