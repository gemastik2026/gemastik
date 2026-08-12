import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Platform audit route contract", () => {
  it("defines an authorized Platform audit page using the shared explorer", () => {
    const routePath = path.join(process.cwd(), "app/(management)/platform/audit/page.tsx");
    expect(fs.existsSync(routePath)).toBe(true);
    if (!fs.existsSync(routePath)) return;

    const source = fs.readFileSync(routePath, "utf8");
    expect(source).toContain("requirePlatformAdmin");
    expect(source).toContain("listPlatformAuditEvents");
    expect(source).toContain("<AuditWorkspace");
    expect(source).toContain('scope="platform"');
  });
});
