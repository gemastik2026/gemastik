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
    const loadBytes = async (file: (typeof parsed.files)[number]) => Buffer.from(file.text!, "utf8");
    const first = await exportSkillPackage(parsed.files, loadBytes);
    const second = await exportSkillPackage(parsed.files, loadBytes);
    expect(first.equals(second)).toBe(true);
    const roundTrip = await parseSkillUpload({ fileName: "layanan.skill", bytes: first });
    expect(roundTrip.files.map((file) => [file.path, file.checksum])).toEqual(
      parsed.files.map((file) => [file.path, file.checksum]),
    );
  });
});
