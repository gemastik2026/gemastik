import { describe, expect, it } from "vitest";
import { skillCommitInputSchema } from "@/lib/skills/schema";
import { GENERATION_MODEL } from "@/lib/ai/types";

const validInput = {
  agentId: "00000000-0000-4000-8000-000000000701",
  skillId: null,
  expectedLockVersion: 1,
  source: "ai" as const,
  modelName: "gemma4:26b",
  files: [
    {
      id: "00000000-0000-4000-8000-000000000702",
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: 1,
      checksum: "a".repeat(64),
      isText: true,
      text: "x",
      stagedFileToken: null,
    },
  ],
  stagedUploadId: null,
};

describe("skill generation model metadata", () => {
  it("accepts lock version 0 for a new Skill", () => {
    expect(
      skillCommitInputSchema.parse({ ...validInput, expectedLockVersion: 0 }).expectedLockVersion,
    ).toBe(0);
  });

  it("accepts the locked Gemma 4 26B identity", () => {
    expect(skillCommitInputSchema.parse(validInput).modelName).toBe("gemma4:26b");
    expect(skillCommitInputSchema.parse(validInput).modelName).toBe(GENERATION_MODEL);
  });

  it("rejects the former platform identity", () => {
    expect(
      skillCommitInputSchema.safeParse({
        ...validInput,
        modelName: "gemma4:e2b-it-bf16",
      }).success,
    ).toBe(false);
  });

  it("rejects the former Qwen identity", () => {
    expect(
      skillCommitInputSchema.safeParse({
        ...validInput,
        modelName: "qwen3:14b",
      }).success,
    ).toBe(false);
  });
});
