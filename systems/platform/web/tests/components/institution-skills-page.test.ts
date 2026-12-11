import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const pagePath = path.join(
  process.cwd(),
  "app/(management)/workspace/[institutionSlug]/skills/page.tsx",
);

describe("institution Skills page", () => {
  it("renders the institution-scoped MCP Skill catalogue", () => {
    const source = fs.readFileSync(pagePath, "utf8");

    expect(source).toContain('title="Katalog Skill MCP"');
    expect(source).toContain("getMcpCatalogPage");
    expect(source).toContain("management.scope.institutionId");
  });
});
