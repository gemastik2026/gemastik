import { describe, expect, it } from "vitest";
import { applySkillProposal, assertDescriptionOnlyChange } from "@/lib/skills/proposal";
import type { SkillPackageFile } from "@/lib/skills/types";

const skillText = `---
name: layanan-ppid
description: Deskripsi lama.
---
Jawab ringkas.
`;

const base: SkillPackageFile[] = [{
  id: "00000000-0000-4000-8000-000000000101",
  path: "SKILL.md",
  mimeType: "text/markdown",
  byteSize: Buffer.byteLength(skillText),
  checksum: "0".repeat(64),
  isText: true,
  text: skillText,
  stagedFileToken: null,
}];

describe("AI proposal application", () => {
  it("applies only selected text operations and never deletes SKILL.md", () => {
    const next = applySkillProposal(base, {
      operations: [
        { op: "update", path: "SKILL.md", text: skillText.replace("lama", "baru") },
        { op: "create", path: "references/sop.md", text: "# SOP\n" },
      ],
    }, new Set(["references/sop.md"]));
    expect(next.find((file) => file.path === "SKILL.md")?.text).toBe(skillText);
    expect(next.find((file) => file.path === "references/sop.md")?.text).toBe("# SOP\n");
    expect(() => applySkillProposal(base, {
      operations: [{ op: "delete", path: "SKILL.md" }],
    }, new Set(["SKILL.md"]))).toThrow("SKILL.md tidak dapat dihapus.");
  });

  it("accepts a description-only change and rejects name/body/file changes", () => {
    const description = skillText.replace("Deskripsi lama.", "Menjawab saat warga meminta layanan PPID.");
    expect(() => assertDescriptionOnlyChange(base, [{ ...base[0], text: description }])).not.toThrow();
    expect(() => assertDescriptionOnlyChange(base, [{ ...base[0], text: skillText.replace("layanan-ppid", "nama-baru") }])).toThrow();
    expect(() => assertDescriptionOnlyChange(base, [{ ...base[0], text: skillText.replace("Jawab ringkas.", "Isi berubah.") }])).toThrow();
  });
});
