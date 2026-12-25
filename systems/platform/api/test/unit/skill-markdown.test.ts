import { describe, expect, it } from "vitest";
import { normalizeSkillName, parseCompatibleSkillMarkdown } from "../../src/skills/skill-md";

describe("SKILL.md compatibility validation", () => {
  it("normalizes very long input without slow leading and trailing trim loops", () => {
    const input = `${"-".repeat(50_000)}abc${" ".repeat(50_000)}`;
    const normalized = normalizeSkillName(input);

    expect(normalized).toBe("abc");
  });

  it("truncates long names to 64 characters without leaving a trailing hyphen", () => {
    const normalized = normalizeSkillName(`${"a".repeat(63)} bcd`);

    expect(normalized).toBe("a".repeat(63));
    expect(normalized.length).toBeLessThanOrEqual(64);
  });

  it("falls back to skill when input has no alphanumeric characters", () => {
    expect(normalizeSkillName("-".repeat(100_000))).toBe("skill");
  });

  it("rejects overlong compatibility names and unsafe control characters", () => {
    const markdown = (name: string) =>
      `---\nname: ${JSON.stringify(name)}\ndescription: Deskripsi skill\n---\nIsi instruksi\n`;

    expect(() => parseCompatibleSkillMarkdown(markdown("a".repeat(121)))).toThrow(
      /maksimal 120 karakter/,
    );
    expect(() => parseCompatibleSkillMarkdown(markdown("nama\u0000tidak-aman"))).toThrow(
      /karakter yang tidak aman/,
    );
  });
});
