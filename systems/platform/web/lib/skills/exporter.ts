import { PassThrough } from "node:stream";
import yazl from "yazl";
import { normalizeSkillName } from "./skill-md";
import type { SkillExportFormat, SkillPackageFile } from "./types";

const FIXED_TIME = new Date("1980-01-01T00:00:00.000Z");

export async function exportSkillPackage(
  name: string,
  files: SkillPackageFile[],
  loadBytes: (file: SkillPackageFile) => Promise<Uint8Array>,
  format: SkillExportFormat = "zip",
): Promise<{ filename: string; contentType: string; bytes: Uint8Array }> {
  if (format === "skill") {
    const skillFile = files.find((f) => f.path === "SKILL.md");
    if (!skillFile) throw new Error("SKILL.md tidak ditemukan");
    const bytes = await loadBytes(skillFile);
    return {
      filename: `${normalizeSkillName(name)}.skill`,
      contentType: "text/markdown; charset=utf-8",
      bytes,
    };
  }
  const archive = new yazl.ZipFile();
  for (const file of [...files].sort((a, b) => Buffer.from(a.path).compare(Buffer.from(b.path)))) {
    archive.addBuffer(Buffer.from(await loadBytes(file)), file.path, {
      mtime: FIXED_TIME,
      mode: 0o100644,
      compress: true,
    });
  }
  archive.end({ forceZip64Format: false, comment: "" });
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  archive.outputStream.pipe(output);
  output.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  await new Promise<void>((resolve, reject) => {
    output.on("end", resolve);
    output.on("error", reject);
  });
  return {
    filename: `${normalizeSkillName(name)}.zip`,
    contentType: "application/zip",
    bytes: Buffer.concat(chunks),
  };
}
