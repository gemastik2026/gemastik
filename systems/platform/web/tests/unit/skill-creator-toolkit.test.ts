import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SKILL_CREATOR_TOOLKIT_MOUNT,
  getSkillCreatorToolkitRoot,
  readSkillCreatorToolkitFile,
} from "@/lib/skill-creator/toolkit";

describe("Skill Creator toolkit server boundary", () => {
  it("resolves the checked-in toolkit and keeps the sandbox mount stable", async () => {
    const root = getSkillCreatorToolkitRoot();
    expect(existsSync(root)).toBe(true);
    expect(SKILL_CREATOR_TOOLKIT_MOUNT).toBe("/opt/skill-creator-toolkit");
    await expect(readSkillCreatorToolkitFile("SKILL.md")).resolves.toContain("Skill Creation Process");
    await expect(readSkillCreatorToolkitFile("agents/openai.yaml")).resolves.toContain("default_prompt");
  });

  it("does not allow toolkit reads to escape the allowlisted package", async () => {
    await expect(readSkillCreatorToolkitFile("../SKILL.md")).rejects.toMatchObject({ code: "CREATOR_TOOLKIT_PATH_INVALID" });
    await expect(readSkillCreatorToolkitFile("SKILL.md\0secret")).rejects.toMatchObject({ code: "CREATOR_TOOLKIT_PATH_INVALID" });
  });
});
