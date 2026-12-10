import { describe, expect, it } from "vitest";
import { parseSkillUpload } from "@/lib/skills/archive";

const MARKDOWN = `---
name: qa-skill-edit-20261210-092244
description: Catatan impor tunggal Skills Platform.
---

Tampilkan penanda impor tunggal 20261210-092244 saat merangkum catatan.
`;

describe("parseSkillUpload single entrypoint", () => {
  it("generates agents/openai.yaml that satisfies the metadata contract for long names", async () => {
    const parsed = await parseSkillUpload({
      fileName: "SKILL.md",
      bytes: new TextEncoder().encode(MARKDOWN),
    });
    expect(parsed.validation.status).not.toBe("invalid");
    const yaml = parsed.files.find((file) => file.path === "agents/openai.yaml");
    expect(yaml?.text).toContain("$qa-skill-edit-20261210-092244");
    const shortDescription = /short_description: (.+)/.exec(yaml?.text ?? "")?.[1] ?? "";
    expect(shortDescription.length).toBeLessThanOrEqual(64);
  });
});
