import { PassThrough } from "node:stream";
import yazl from "yazl";
import { describe, expect, it } from "vitest";
import { parseSkillUpload } from "@/lib/skills/archive";
import { rootChecksum } from "@/lib/skills/checksum";

async function zip(entries: Array<{ path: string; body: string | Buffer; mode?: number }>) {
  const archive = new yazl.ZipFile();
  for (const entry of entries) {
    archive.addBuffer(Buffer.from(entry.body), entry.path, {
      mtime: new Date("1980-01-01T00:00:00.000Z"),
      mode: entry.mode ?? 0o100644,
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
  const archive = await zip([{ path: safePath, body }]);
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

const skill = `---
name: layanan-ppid
description: Menjawab pertanyaan PPID.
extra: dipertahankan
---
Gunakan sumber resmi.
`;

const openaiYaml = `interface:
  display_name: "Layanan PPID"
  short_description: "Menjawab pertanyaan layanan PPID"
  default_prompt: "Gunakan $layanan-ppid untuk menjawab pertanyaan layanan."
`;

describe("untrusted Skill package validation", () => {
  it("normalizes one wrapper root and preserves text plus binary files", async () => {
    const bytes = await zip([
      { path: "wrapped/SKILL.md", body: skill },
      { path: "wrapped/agents/openai.yaml", body: openaiYaml },
      { path: "wrapped/scripts/read.ts", body: "export const value = 1;\n" },
      { path: "wrapped/assets/logo.png", body: Buffer.from([0, 1, 2, 3]) },
    ]);
    const parsed = await parseSkillUpload({ fileName: "layanan.zip", bytes });
    expect(parsed.files.map((file) => [file.path, file.isText])).toEqual([
      ["SKILL.md", true],
      ["agents/openai.yaml", true],
      ["assets/logo.png", false],
      ["scripts/read.ts", true],
    ]);
    expect(parsed.validation.status).toBe("warning");
    expect(parsed.validation.warnings).toContainEqual(
      expect.objectContaining({ code: "UNKNOWN_FRONTMATTER" }),
    );
    expect(parsed.rootChecksum).toBe(rootChecksum(parsed.files));
  });

  it.each([
    ["aa/SKILL.md", "../SKILL.md", "PATH_TRAVERSAL"],
    ["aSKILL.md", "/SKILL.md", "ABSOLUTE_PATH"],
    ["aa/SKILL.md", "C:/SKILL.md", "DRIVE_PREFIX"],
    ["aa/SKILL.md", "a//SKILL.md", "EMPTY_SEGMENT"],
  ])("rejects unsafe path %s", async (safePath, path, code) => {
    const bytes = await zipWithUnsafePath(safePath, path, skill);
    await expect(parseSkillUpload({ fileName: "unsafe.zip", bytes })).rejects.toMatchObject({
      code,
    });
  });

  it("rejects Unicode/case collisions and non-regular entries", async () => {
    const collision = await zip([
      { path: "SKILL.md", body: skill },
      { path: "References/é.txt", body: "satu" },
      { path: "references/e\u0301.txt", body: "dua" },
    ]);
    await expect(
      parseSkillUpload({ fileName: "collision.zip", bytes: collision }),
    ).rejects.toMatchObject({ code: "DUPLICATE_PATH" });

    const symlink = await zip([
      { path: "SKILL.md", body: skill },
      { path: "scripts/link", body: "../secret", mode: 0o120777 },
    ]);
    await expect(parseSkillUpload({ fileName: "link.zip", bytes: symlink })).rejects.toMatchObject({
      code: "NON_REGULAR_ENTRY",
    });
  });

  it("rejects missing/duplicate entrypoints and bounded resources", async () => {
    const missing = await zip([{ path: "README.md", body: "bukan entrypoint" }]);
    await expect(
      parseSkillUpload({ fileName: "missing.zip", bytes: missing }),
    ).rejects.toMatchObject({ code: "SKILL_MD_COUNT" });

    const tooDeep = await zip([
      {
        path: `${Array.from({ length: 21 }, (_, index) => `d${index}`).join("/")}/SKILL.md`,
        body: skill,
      },
    ]);
    await expect(parseSkillUpload({ fileName: "deep.zip", bytes: tooDeep })).rejects.toMatchObject({
      code: "PATH_DEPTH",
    });
  });

  it("detects specFlavor based on frontmatter keys", async () => {
    const openaiSkill = await parseSkillUpload({
      fileName: "SKILL.md",
      bytes: Buffer.from(`---
name: test
description: Test
metadata:
  owner: test
---
Body
`),
    });
    expect(openaiSkill.specFlavor).toBe("openai");

    const anthropicSkill = await parseSkillUpload({
      fileName: "SKILL.md",
      bytes: Buffer.from(`---
name: test
description: Test
compatibility:
  anthropic: true
---
Body
`),
    });
    expect(anthropicSkill.specFlavor).toBe("anthropic");

    const genericSkill = await parseSkillUpload({
      fileName: "SKILL.md",
      bytes: Buffer.from(`---
name: test
description: Test
---
Body
`),
    });
    expect(genericSkill.specFlavor).toBe("generic");
  });

  it("rejects binary SKILL.md", async () => {
    await expect(
      parseSkillUpload({ fileName: "SKILL.md", bytes: Buffer.from([0xff, 0xfe, 0x00, 0x00]) }),
    ).rejects.toMatchObject({ code: "SKILL_MD_BINARY" });
  });

  it("rejects archives exceeding file count", async () => {
    const archive = new yazl.ZipFile();
    archive.addBuffer(Buffer.from("---\nname: test\ndescription: test\n---\nbody"), "SKILL.md", {
      mtime: new Date("1980-01-01T00:00:00.000Z"),
      mode: 0o100644,
    });
    archive.addBuffer(
      Buffer.from(
        "interface:\n  display_name: Test\n  short_description: A valid test description.\n  default_prompt: Use $test for testing.\n",
      ),
      "agents/openai.yaml",
      { mtime: new Date("1980-01-01T00:00:00.000Z"), mode: 0o100644 },
    );
    for (let i = 0; i < 510; i++) {
      archive.addBuffer(Buffer.from("x"), `file${i}.txt`, {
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
    const bytes = Buffer.concat(chunks);
    await expect(parseSkillUpload({ fileName: "big.zip", bytes })).rejects.toMatchObject({
      code: "FILE_COUNT",
    });
  });

  it("accepts a single SKILL.md without treating its bytes as instructions", async () => {
    const parsed = await parseSkillUpload({ fileName: "SKILL.md", bytes: Buffer.from(skill) });
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]).toMatchObject({ path: "SKILL.md", text: skill });
  });

  it("accepts a package containing only the required SKILL.md", async () => {
    const bytes = await zip([{ path: "SKILL.md", body: skill }]);
    const parsed = await parseSkillUpload({ fileName: "minimal.zip", bytes });

    expect(parsed.files.map((file) => file.path)).toEqual(["SKILL.md"]);
    expect(parsed.validation.errors).toEqual([]);
  });

  it("accepts .skill file as plain UTF-8 text, not ZIP", async () => {
    const parsed = await parseSkillUpload({
      fileName: "my-skill.skill",
      bytes: Buffer.from(skill),
    });
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]).toMatchObject({ path: "SKILL.md", text: skill });
  });

  it("accepts .md file as plain UTF-8 text, not ZIP", async () => {
    const parsed = await parseSkillUpload({ fileName: "my-skill.md", bytes: Buffer.from(skill) });
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]).toMatchObject({ path: "SKILL.md", text: skill });
  });

  it("rejects .skill file with binary content", async () => {
    await expect(
      parseSkillUpload({ fileName: "binary.skill", bytes: Buffer.from([0xff, 0xfe, 0x00, 0x00]) }),
    ).rejects.toMatchObject({ code: "SKILL_MD_BINARY" });
  });
});
