import { createHash, randomBytes } from "node:crypto";

export const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export function newRunId(): string {
  return randomBytes(6).toString("hex");
}

export function knowledgeToken(runId: string): string {
  return `KEBIJAKAN-SINTETIS-${runId.toUpperCase()}`;
}

export function controlledPageToken(runId: string): string {
  return `PUBLIK-SINTETIS-${runId.toUpperCase()}`;
}

export function syntheticNik(_runId: string): string {
  const middle = (BigInt(`0x${randomBytes(4).toString("hex")}`) % 99_999_999n)
    .toString()
    .padStart(8, "0");
  const tail = (BigInt(`0x${randomBytes(2).toString("hex")}`) % 9_999n).toString().padStart(4, "0");
  return `3515${middle}${tail}`;
}

export function syntheticPdf(text: string): Buffer {
  const escaped = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT\n/F1 16 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${String(Buffer.byteLength(stream, "ascii"))} >>\nstream\n${stream}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n", "latin1")];
  let offset = chunks[0]?.length ?? 0;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const objectText = `${String(index + 1)} 0 obj\n${body}\nendobj\n`;
    const bytes = Buffer.from(objectText, "latin1");
    chunks.push(bytes);
    offset += bytes.length;
  });
  const xrefOffset = offset;
  const xrefLines = [
    "xref",
    `0 ${String(objects.length + 1)}`,
    "0000000000 65535 f ",
    ...offsets.map((value) => `${String(value).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${String(objects.length + 1)} /Root 1 0 R >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF",
    "",
  ];
  chunks.push(Buffer.from(xrefLines.join("\n"), "ascii"));
  return Buffer.concat(chunks);
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function documentPayload(
  fieldKey: string,
  bytes: Buffer,
  mimeType: string,
): {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  data: string;
  sha256: string;
} {
  return {
    field_key: fieldKey,
    filename: fieldKey,
    mime_type: mimeType,
    size_bytes: bytes.length,
    data: bytes.toString("base64"),
    sha256: sha256Hex(bytes),
  };
}
