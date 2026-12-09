import { PassThrough } from "node:stream";
import yazl from "yazl";
import { describe, expect, it } from "vitest";
import { inspectSkillImport, UnsupportedFormatError } from "@/lib/skills/import";

async function createZip(entries: Array<{ path: string; body: string | Buffer }>) {
  const archive = new yazl.ZipFile();
  for (const entry of entries) {
    archive.addBuffer(Buffer.from(entry.body), entry.path, {
      mtime: new Date("1980-01-01T00:00:00.000Z"),
      mode: 0o100644,
    });
  }
  archive.end();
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

async function zipWithUnsafePath(safePath: string, unsafePath: string, body: string) {
  if (Buffer.byteLength(safePath) !== Buffer.byteLength(unsafePath)) {
    throw new Error("Test path replacements must have equal byte length.");
  }
  const archive = await createZip([{ path: safePath, body }]);
  const safe = Buffer.from(safePath);
  const unsafe = Buffer.from(unsafePath);
  let replacements = 0;
  for (let offset = 0; offset <= archive.length - safe.length; offset += 1) {
    if (archive.subarray(offset, offset + safe.length).equals(safe)) {
      unsafe.copy(archive, offset);
      replacements += 1;
    }
  }
  if (replacements !== 2)
    throw new Error(`Expected local and central ZIP path entries, found ${replacements}.`);
  return archive;
}

const validSkill = `---
name: layanan-ppid
description: Menjawab pertanyaan PPID.
---
Gunakan sumber resmi.
`;

const openaiYaml = `interface:
  display_name: "Layanan PPID"
  short_description: "Menjawab pertanyaan layanan PPID"
  default_prompt: "Gunakan $layanan-ppid untuk menjawab pertanyaan layanan."
`;

describe("inspectSkillImport", () => {
  it("accepts .skill file as entrypoint", async () => {
    const file = new File([validSkill], "my-skill.skill", { type: "text/markdown" });
    const preview = await inspectSkillImport(file);

    expect(preview.kind).toBe("entrypoint");
    expect(preview.files).toHaveLength(2);
    expect(preview.files[0].path).toBe("SKILL.md");
    expect(preview.files[0].isText).toBe(true);
    expect(preview.files[0].origin.kind).toBe("import");
    expect(preview.files[0].origin.kind).toBe("import");
    if (preview.files[0].origin.kind === "import") {
      expect(preview.files[0].origin.sourcePath).toBe("my-skill.skill");
    }
    expect(preview.files[0].text).toBe(validSkill);
    expect(preview.validation.status).toBe("valid");
    expect(preview.rootChecksum).toMatch(/^[a-f0-9]{64}$/);
  });

  it("accepts .md file as entrypoint", async () => {
    const file = new File([validSkill], "my-skill.md", { type: "text/markdown" });
    const preview = await inspectSkillImport(file);

    expect(preview.kind).toBe("entrypoint");
    expect(preview.files).toHaveLength(2);
    expect(preview.files[0].path).toBe("SKILL.md");
    expect(preview.files[0].origin.kind).toBe("import");
    expect(preview.files[0].text).toBe(validSkill);
  });

  it("accepts .zip file with root SKILL.md as package", async () => {
    const zipBytes = await createZip([
      { path: "SKILL.md", body: validSkill },
      { path: "agents/openai.yaml", body: openaiYaml },
      { path: "scripts/read.ts", body: "export const value = 1;\n" },
    ]);
    const file = new File([zipBytes], "package.zip", { type: "application/zip" });
    const preview = await inspectSkillImport(file);

    expect(preview.kind).toBe("package");
    expect(preview.files).toHaveLength(3);
    expect(preview.files.map((f) => f.path)).toEqual([
      "SKILL.md",
      "agents/openai.yaml",
      "scripts/read.ts",
    ]);
    expect(preview.files.every((f) => f.origin.kind === "import")).toBe(true);
    expect(preview.validation.status).toBe("valid");
    expect(preview.rootChecksum).toMatch(/^[a-f0-9]{64}$/);
  });

  it("strips wrapper directory from .zip import", async () => {
    const zipBytes = await createZip([
      { path: "wrapper/SKILL.md", body: validSkill },
      { path: "wrapper/agents/openai.yaml", body: openaiYaml },
      { path: "wrapper/scripts/read.ts", body: "export const value = 1;\n" },
    ]);
    const file = new File([zipBytes], "wrapped.zip", { type: "application/zip" });
    const preview = await inspectSkillImport(file);

    expect(preview.files.map((f) => f.path)).toEqual([
      "SKILL.md",
      "agents/openai.yaml",
      "scripts/read.ts",
    ]);
  });

  it("rejects .skill file containing ZIP bytes as invalid UTF-8", async () => {
    const zipBytes = await createZip([
      { path: "SKILL.md", body: validSkill },
      { path: "agents/openai.yaml", body: openaiYaml },
    ]);
    const file = new File([zipBytes], "evil.skill", { type: "text/markdown" });
    await expect(inspectSkillImport(file)).rejects.toThrow();
  });

  it("rejects ZIP with two SKILL.md entries (no root entrypoint)", async () => {
    const zipBytes = await createZip([
      { path: "a/SKILL.md", body: validSkill },
      { path: "b/SKILL.md", body: "---\nname: other\ndescription: other\n---\nbody" },
    ]);
    const file = new File([zipBytes], "dup.zip", { type: "application/zip" });
    await expect(inspectSkillImport(file)).rejects.toMatchObject({ code: "SKILL_MD_COUNT" });
  });

  it("rejects ZIP with duplicate paths after case normalization", async () => {
    const zipBytes = await createZip([
      { path: "w/SKILL.md", body: validSkill },
      { path: "w/skill.md", body: "---\nname: other\ndescription: other\n---\nbody" },
    ]);
    const file = new File([zipBytes], "case-dup.zip", { type: "application/zip" });
    await expect(inspectSkillImport(file)).rejects.toThrow();
  });

  it.each([
    ["aa/SKILL.md", "../SKILL.md", "PATH_TRAVERSAL"],
    ["aSKILL.md", "/SKILL.md", "ABSOLUTE_PATH"],
    ["aa/SKILL.md", "C:/SKILL.md", "DRIVE_PREFIX"],
  ])("rejects ZIP with unsafe path %s", async (_safePath, unsafePath, code) => {
    const bytes = await zipWithUnsafePath(_safePath, unsafePath, validSkill);
    const file = new File([bytes], "unsafe.zip", { type: "application/zip" });
    await expect(inspectSkillImport(file)).rejects.toMatchObject({ code });
  });

  it("rejects unsupported file format", async () => {
    const file = new File(["content"], "script.exe", { type: "application/octet-stream" });
    await expect(inspectSkillImport(file)).rejects.toThrow(UnsupportedFormatError);
  });
});
