import { describe, expect, it } from "vitest";
import {
  createManualSkillMarkdown,
  createSkillMarkdownFromProjection,
  normalizeSkillName,
  parseCompatibleSkillMarkdown,
  parseSkillMarkdown,
  projectSkillMarkdown,
  serializeSkillMarkdown,
} from "@/lib/skills/skill-md";

describe("SKILL.md canonical document", () => {
  it("preserves unknown frontmatter while projecting runtime fields", () => {
    const source = `---
name: layanan-ppid
description: Menjawab saat warga meminta layanan PPID.
license: MIT
metadata:
  owner: Diskominfo
---
Gunakan sumber resmi.
`;
    const parsed = parseSkillMarkdown(source);
    expect(parsed.frontmatter).toEqual({
      name: "layanan-ppid",
      description: "Menjawab saat warga meminta layanan PPID.",
      license: "MIT",
      metadata: { owner: "Diskominfo" },
    });
    expect(projectSkillMarkdown(source)).toEqual({
      name: "layanan-ppid",
      description: "Menjawab saat warga meminta layanan PPID.",
      instructions: "Gunakan sumber resmi.",
    });
    const reParsed = parseSkillMarkdown(serializeSkillMarkdown(parsed));
    expect(reParsed.frontmatter).toEqual(parsed.frontmatter);
    expect(reParsed.body).toBe(parsed.body);
  });

  it("normalizes a manual name and rejects malformed frontmatter", () => {
    expect(normalizeSkillName(" Layanan Aduan Warga! ")).toBe("layanan-aduan-warga");
    expect(normalizeSkillName("ÆØÅ")).toBe("a");
    expect(() => parseSkillMarkdown("---\nname: [\n---\n")).toThrow(
      "Frontmatter SKILL.md tidak valid.",
    );
  });

  it("recovers a safe unquoted-colon description in compatibility mode", () => {
    const parsed = parseCompatibleSkillMarkdown(`---
name: pdf-processing
description: Use this skill when: handling PDF documents
---
Read the reference.
`);

    expect(parsed.document.frontmatter.description).toBe(
      "Use this skill when: handling PDF documents",
    );
    expect(parsed.warnings).toContainEqual(
      expect.objectContaining({ code: "FRONTMATTER_RECOVERED" }),
    );
  });

  it("keeps the specification description limit and accepts a body beyond the legacy limit", () => {
    const description = "d".repeat(1_024);
    const body = "line\n".repeat(1_401);
    const parsed = parseSkillMarkdown(`---
name: long-skill
description: ${description}
---
${body}`);

    expect(parsed.frontmatter.description).toHaveLength(1_024);
    expect(parsed.body.length).toBeGreaterThan(6_000);
  });

  it("retains a safe noncanonical imported name within the database boundary", () => {
    const name = "Imported Skill With Spaces And A Long Compatibility Name";
    const parsed = parseCompatibleSkillMarkdown(
      `---\nname: ${name}\ndescription: Imported package\n---\nbody`,
    );
    expect(parsed.document.frontmatter.name).toBe(name);
    expect(parsed.warnings).toContainEqual(expect.objectContaining({ code: "NAME_NON_CANONICAL" }));
  });

  it("handles empty body and body with only whitespace", () => {
    const withEmpty = `---
name: test
description: Test.
---
`;
    const parsed = parseSkillMarkdown(withEmpty);
    expect(parsed.body).toBe("");

    const withWhitespace = `---
name: test
description: Test.
---
   
`;
    expect(parseSkillMarkdown(withWhitespace).body).toBe("");
  });

  it("normalizes leading/trailing hyphens and long names", () => {
    expect(normalizeSkillName("---hello---")).toBe("hello");
    expect(normalizeSkillName("a" + "b".repeat(100))).toHaveLength(64);
  });

  it("createManualSkillMarkdown produces valid output", () => {
    const result = createManualSkillMarkdown("nama skill baru!");
    const parsed = parseSkillMarkdown(result);
    expect(parsed.frontmatter.name).toBe("nama-skill-baru");
    expect(parsed.frontmatter.description).toBe("Jelaskan kapan Skill ini harus digunakan.");
    expect(() => parseSkillMarkdown(result)).not.toThrow();
  });

  it("round-trips body text through serialize", () => {
    const source = `---
name: test
description: Test.
---
Gunakan sumber resmi.
`;
    const parsed = parseSkillMarkdown(source);
    const serialized = serializeSkillMarkdown(parsed);
    const reparsed = parseSkillMarkdown(serialized);
    expect(reparsed.body).toBe(parsed.body);
  });

  it("converts a legacy projection to canonical SKILL.md", () => {
    const markdown = createSkillMarkdownFromProjection({
      name: "Layanan PPID",
      description: "",
      instructions: "",
    });

    expect(projectSkillMarkdown(markdown)).toEqual({
      name: "layanan-ppid",
      description: "Jelaskan kapan Skill ini harus digunakan.",
      instructions: "",
    });
  });
});
