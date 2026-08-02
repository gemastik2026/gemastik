import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("persistent Skill evaluation removal", () => {
  it("drops the old session table and creates no replacement Creator table", () => {
    const sql = fs.readFileSync(
      path.join(root, "supabase/migrations/20260801110000_remove_persistent_skill_evaluations.sql"),
      "utf8",
    );
    expect(sql).toMatch(/drop table if exists public\.skill_evaluation_sessions cascade/i);
    expect(sql).not.toMatch(/create table/i);
  });

  it("removes old UI, routes, library, and one-shot generator", () => {
    for (const relative of [
      "components/skill-studio/ai-panel.tsx",
      "components/skill-studio/evaluation",
      "lib/skills/generator.ts",
      "lib/skill-evaluations",
      "app/api/internal/skill-evaluations",
      "app/api/workspaces/[institutionSlug]/skill-evaluations",
      "contracts/skill-evaluator-v1.openapi.yaml",
      "tests/e2e/helpers/skill-generator-server.ts",
      "tests/e2e/helpers/skill-evaluator-server.ts",
      "tests/e2e/agent-skill-evaluation.spec.ts",
      "tests/integration/skill-evaluation-security.test.ts",
      "tests/acceptance/skill-evaluation-persistence.test.ts",
      "tests/fixtures/skill-evaluation",
    ]) expect(fs.existsSync(path.join(root, relative))).toBe(false);
  });
});
