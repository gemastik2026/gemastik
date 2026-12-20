import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MAX_PAGES_TO_INSPECT = 20;
const MAX_SCANNED_PAGES_TO_RENDER = 12;
const MIN_NATIVE_TEXT_CHARS_PER_PAGE = 40;

type RenderedPdfPage = {
  pageNumber: number;
  pngBytes: Buffer;
};

export type PdfRenderResult = {
  totalPages: number;
  renderedPages: RenderedPdfPage[];
};

async function getPdfPageCount(pdfPath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("pdfinfo", [pdfPath], {
      timeout: 15_000,
    });
    const match = /^Pages:\s*(\d+)/m.exec(stdout);
    return match ? Number.parseInt(requiredValue(match[1]), 10) : 0;
  } catch {
    return 0;
  }
}

async function getPageNativeTextLength(pdfPath: string, pageNumber: number): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "pdftotext",
      ["-f", String(pageNumber), "-l", String(pageNumber), pdfPath, "-"],
      { timeout: 15_000 },
    );
    return stdout.replace(/\s+/g, "").length;
  } catch {
    return 0;
  }
}

async function renderPageToPng(
  pdfPath: string,
  outPrefix: string,
  pageNumber: number,
): Promise<Buffer | null> {
  try {
    await execFileAsync(
      "pdftoppm",
      [
        "-png",
        "-r",
        "150",
        "-singlefile",
        "-f",
        String(pageNumber),
        "-l",
        String(pageNumber),
        pdfPath,
        outPrefix,
      ],
      { timeout: 30_000 },
    );
    return await readFile(`${outPrefix}.png`);
  } catch {
    return null;
  }
}

export async function renderScannedPdfPages(
  pdfBytes: Uint8Array,
  options?: { forceRender?: boolean | undefined },
): Promise<PdfRenderResult> {
  const workDir = await mkdtemp(join(tmpdir(), "govagent-pdf-"));
  try {
    const pdfPath = join(workDir, "input.pdf");
    await writeFile(pdfPath, pdfBytes);

    const totalPages = await getPdfPageCount(pdfPath);
    if (totalPages <= 0) {
      return { totalPages: 0, renderedPages: [] };
    }

    const inspectCount = Math.min(totalPages, MAX_PAGES_TO_INSPECT);
    const renderedPages: RenderedPdfPage[] = [];

    for (let page = 1; page <= inspectCount; page++) {
      if (renderedPages.length >= MAX_SCANNED_PAGES_TO_RENDER) break;
      const nativeChars = options?.forceRender ? 0 : await getPageNativeTextLength(pdfPath, page);
      if (options?.forceRender || nativeChars < MIN_NATIVE_TEXT_CHARS_PER_PAGE) {
        const outPrefix = join(workDir, `page-${String(page)}`);
        const pngBytes = await renderPageToPng(pdfPath, outPrefix, page);
        if (pngBytes && pngBytes.byteLength > 0) {
          renderedPages.push({ pageNumber: page, pngBytes });
        }
      }
    }

    return { totalPages, renderedPages };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
