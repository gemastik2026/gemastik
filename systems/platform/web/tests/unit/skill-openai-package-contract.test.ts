import { PassThrough } from "node:stream";
import yazl from "yazl";
import { describe, expect, it } from "vitest";
import { parseSkillUpload } from "@/lib/skills/archive";
import { exportSkillPackage } from "@/lib/skills/exporter";
import { validatePackageFilesWithBytes } from "@/lib/skills/validator";
import { SKILL_PACKAGE_LIMITS } from "@/lib/skills/schema";
import type { SkillPackageFile } from "@/lib/skills/types";

const SKILL_MD = `---
name: layanan-ppid
description: Menjawab pertanyaan PPID.
---
Gunakan sumber resmi.
`;

const OPENAI_YAML = `interface:
  display_name: "Layanan PPID"
  short_description: "Menjawab pertanyaan layanan PPID"
  default_prompt: "Gunakan $layanan-ppid untuk menjawab pertanyaan layanan."
`;

async function zip(entries: Array<{ path: string; body: string | Buffer }>) {
  const archive = new yazl.ZipFile();
  for (const entry of entries) {
    archive.addBuffer(Buffer.from(entry.body), entry.path, {
      mtime: new Date("1980-01-01T00:00:00.000Z"),
      mode: 0o100644,
    });
  }
  archive.end({ forceZip64Format: false, comment: "" });
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  archive.outputStream.pipe(output);
  await new Promise<void>((resolve, reject) => {
    output.on("end", resolve);
    output.on("error", reject);
  });
  return Buffer.concat(chunks);
}

function raw(path: string, bytes: Uint8Array) {
  return { id: crypto.randomUUID(), path, bytes };
}

function validRaw(extra: Array<{ path: string; bytes: Uint8Array }> = []) {
  return [
    raw("SKILL.md", Buffer.from(SKILL_MD)),
    raw("agents/openai.yaml", Buffer.from(OPENAI_YAML)),
    ...extra.map((entry) => raw(entry.path, entry.bytes)),
  ];
}

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
    throw new Error(`Expected ${code}`);
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

describe("OpenAI Skill package contract", () => {
  it("publishes the official archive, per-file, expanded, and file-count limits", () => {
    expect(SKILL_PACKAGE_LIMITS.archiveBytes).toBe(50 * 1024 * 1024);
    expect(SKILL_PACKAGE_LIMITS.maxFileBytes).toBe(25 * 1024 * 1024);
    expect(SKILL_PACKAGE_LIMITS.expandedBytes).toBe(100 * 1024 * 1024);
    expect(SKILL_PACKAGE_LIMITS.files).toBe(500);
  });

  it("normalizes one case-insensitive entrypoint and wrapper folder while preserving metadata", async () => {
    const bytes = await zip([
      { path: "Layanan/skill.md", body: SKILL_MD },
      { path: "Layanan/agents/openai.yaml", body: OPENAI_YAML },
    ]);
    const parsed = await parseSkillUpload({ fileName: "layanan.zip", bytes });
    expect(parsed.files.map((file) => file.path)).toEqual(["SKILL.md", "agents/openai.yaml"]);
  });

  it("rejects duplicate case-insensitive entrypoints but accepts missing OpenAI metadata", async () => {
    const duplicate = await zip([
      { path: "skill.md", body: SKILL_MD },
      { path: "SKILL.md", body: SKILL_MD },
      { path: "agents/openai.yaml", body: OPENAI_YAML },
    ]);
    await expect(
      parseSkillUpload({ fileName: "duplicate.zip", bytes: duplicate }),
    ).rejects.toMatchObject({ code: "DUPLICATE_PATH" });

    expect(() =>
      validatePackageFilesWithBytes([raw("SKILL.md", Buffer.from(SKILL_MD))]),
    ).not.toThrow();

    expectCode(
      () =>
        validatePackageFilesWithBytes([
          raw("SKILL.md", Buffer.from(SKILL_MD)),
          raw(
            "agents/openai.yaml",
            Buffer.from(
              "interface:\n  display_name: Broken\n  short_description: Broken metadata\n  default_prompt: Use $other-skill.\n",
            ),
          ),
        ]),
      "OPENAI_YAML_INVALID",
    );
  });

  it("rejects an individual file above 25 MiB and more than 500 files", () => {
    expectCode(
      () =>
        validatePackageFilesWithBytes(
          validRaw([
            {
              path: "assets/huge.bin",
              bytes: new Uint8Array(SKILL_PACKAGE_LIMITS.maxFileBytes + 1),
            },
          ]),
        ),
      "FILE_SIZE",
    );

    const many = validRaw();
    for (let index = 0; index < 499; index += 1) {
      many.push(raw(`references/${index}.txt`, Buffer.from("x")));
    }
    expectCode(() => validatePackageFilesWithBytes(many), "FILE_COUNT");
  });

  it("exports a deterministic top-level skill folder and imports it back", async () => {
    const parsed = validatePackageFilesWithBytes(validRaw()).package;
    const loadBytes = async (file: SkillPackageFile) => Buffer.from(file.text ?? "", "utf8");
    const first = await exportSkillPackage("layanan-ppid", parsed.files, loadBytes);
    const second = await exportSkillPackage("layanan-ppid", parsed.files, loadBytes);
    expect(first.filename).toBe("layanan-ppid.zip");
    expect(first.contentType).toBe("application/zip");
    expect(first.bytes).toEqual(second.bytes);
    const roundTrip = await parseSkillUpload({ fileName: first.filename, bytes: first.bytes });
    expect(roundTrip.files.map((file) => file.path)).toEqual(["SKILL.md", "agents/openai.yaml"]);
  });
});
