import { describe, expect, it } from "vitest";
import { exportSkillPackage } from "@/lib/skills/exporter";
import { parseSkillUpload } from "@/lib/skills/archive";

describe("deterministic .skill export", () => {
  it("emits byte-identical archives and round-trips text plus binary data", async () => {
    const skillText = `---
name: layanan
description: Menjawab layanan warga.
---
Jawab ringkas.
`;
    const parsed = await parseSkillUpload({ fileName: "SKILL.md", bytes: Buffer.from(skillText) });
    const loadBytes = async (file: (typeof parsed.files)[number]) =>
      Buffer.from(file.text!, "utf8");
    const first = await exportSkillPackage("layanan", parsed.files, loadBytes);
    const second = await exportSkillPackage("layanan", parsed.files, loadBytes);
    expect(first.bytes).toEqual(second.bytes);
    const roundTrip = await parseSkillUpload({ fileName: "layanan.zip", bytes: first.bytes });
    expect(roundTrip.files.map((file) => [file.path, file.checksum])).toEqual(
      parsed.files.map((file) => [file.path, file.checksum]),
    );
  });

  it("exports .skill format as SKILL.md bytes with markdown content-type", async () => {
    const skillText = `---
name: test-skill
description: A test skill.
---
Body.
`;
    const parsed = await parseSkillUpload({ fileName: "SKILL.md", bytes: Buffer.from(skillText) });
    const loadBytes = async (file: (typeof parsed.files)[number]) =>
      Buffer.from(file.text!, "utf8");
    const result = await exportSkillPackage("test-skill", parsed.files, loadBytes, "skill");

    expect(result.filename).toBe("test-skill.skill");
    expect(result.contentType).toBe("text/markdown; charset=utf-8");
    expect(result.bytes).toEqual(Buffer.from(skillText));
  });

  it("exports .zip format as ZIP with all files", async () => {
    const skillText = `---
name: multi-file
description: Multi-file test.
---
Body.
`;
    const parsed = await parseSkillUpload({ fileName: "SKILL.md", bytes: Buffer.from(skillText) });
    const loadBytes = async (file: (typeof parsed.files)[number]) =>
      Buffer.from(file.text!, "utf8");
    const result = await exportSkillPackage("multi-file", parsed.files, loadBytes, "zip");

    expect(result.filename).toBe("multi-file.zip");
    expect(result.contentType).toBe("application/zip");
    expect(result.bytes.byteLength).toBeGreaterThan(0);

    const roundTrip = await parseSkillUpload({ fileName: "multi-file.zip", bytes: result.bytes });
    expect(roundTrip.files.map((f) => f.path)).toEqual(["SKILL.md", "agents/openai.yaml"]);
    expect(roundTrip.files[0].text).toBe(skillText);
  });
});
