import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = fs.readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260804120000_rename_global_agent_bojonegoro.sql",
  ),
  "utf8",
);

describe("global Agent rename migration contract", () => {
  it("updates only the persisted global Agent from Gemastik to Agen Bojonegoro", () => {
    expect(sql).toMatch(/update public\.agents/i);
    expect(sql).toContain(
      "id = '00000000-0000-4000-8000-000000000001'::uuid",
    );
    expect(sql).toContain("name = 'Gemastik'");
    expect(sql).toContain("'Agen Bojonegoro'");
  });
});
