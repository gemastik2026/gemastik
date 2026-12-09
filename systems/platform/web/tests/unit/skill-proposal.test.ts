import { describe, expect, it } from "vitest";
import { applySkillProposalOperation, validateProposalOperation } from "@/lib/skills/proposal";
import type { SkillWorkingFile } from "@/lib/skills/types";

const skillText = `---
name: layanan-ppid
description: Deskripsi lama.
---
Jawab ringkas.
`;

const base: SkillWorkingFile[] = [
  {
    id: "00000000-0000-4000-8000-000000000101",
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: 0,
    checksum: "0".repeat(64),
    isText: true,
    text: skillText,
    stagedFileToken: null,
    origin: { kind: "inline" },
  },
];

describe("SkillProposal operations", () => {
  it("applies update operation with before/after diff", () => {
    const updatedText = skillText.replace("lama", "baru");
    const result = applySkillProposalOperation(base, {
      id: "op-1",
      kind: "update",
      path: "SKILL.md",
      before: skillText,
      after: updatedText,
    });
    expect(result.find((f) => f.path === "SKILL.md")?.text).toBe(updatedText);
  });

  it("rejects stale proposal when before text does not match current", () => {
    const staleBefore = skillText.replace("lama", "sudah-diubah");
    expect(() =>
      applySkillProposalOperation(base, {
        id: "op-1",
        kind: "update",
        path: "SKILL.md",
        before: staleBefore,
        after: skillText.replace("lama", "baru"),
      }),
    ).toThrow("basi");
  });

  it("creates a new text file", () => {
    const result = applySkillProposalOperation(base, {
      id: "op-2",
      kind: "create",
      path: "references/sop.md",
      before: null,
      after: "# SOP\n",
    });
    expect(result.find((f) => f.path === "references/sop.md")?.text).toBe("# SOP\n");
  });

  it("deletes a file and never deletes SKILL.md", () => {
    const withExtra = [
      ...base,
      {
        id: "00000000-0000-4000-8000-000000000102",
        path: "extra.txt",
        mimeType: "text/plain",
        byteSize: 3,
        checksum: "a".repeat(64),
        isText: true,
        text: "abc",
        stagedFileToken: null,
        origin: { kind: "inline" } as const,
      },
    ];
    const result = applySkillProposalOperation(withExtra, {
      id: "op-3",
      kind: "delete",
      path: "extra.txt",
      before: "abc",
      after: null,
    });
    expect(result.find((f) => f.path === "extra.txt")).toBeUndefined();
    expect(result.length).toBe(1);

    expect(() =>
      applySkillProposalOperation(base, {
        id: "op-4",
        kind: "delete",
        path: "SKILL.md",
        before: skillText,
        after: null,
      }),
    ).toThrow("SKILL.md");
  });

  it("validates operations: blocks binary, forbidden deletion, and paths outside allowed set", () => {
    const files = [
      {
        id: "f1",
        path: "SKILL.md",
        mimeType: "text/markdown",
        byteSize: 10,
        checksum: "a".repeat(64),
        isText: true,
        text: "---\nname: x\ndescription: x\n---\n",
        stagedFileToken: null,
      },
    ];

    expect(
      validateProposalOperation(
        { id: "o1", kind: "delete", path: "SKILL.md", before: null, after: null },
        files,
      ),
    ).toBe(false);

    expect(
      validateProposalOperation(
        { id: "o2", kind: "create", path: "data.bin", before: null, after: null },
        files,
      ),
    ).toBe(false);

    expect(
      validateProposalOperation(
        { id: "o3", kind: "update", path: "SKILL.md", before: null, after: "new" },
        files,
      ),
    ).toBe(true);
  });
});
