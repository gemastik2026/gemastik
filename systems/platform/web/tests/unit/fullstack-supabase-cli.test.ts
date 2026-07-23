import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("hosted Supabase runtime controls", () => {
  it("validates hosted configuration and never manages a local Supabase lifecycle", async () => {
    const bash = await readFile(path.join(process.cwd(), "scripts/fullstack"), "utf8");
    const powershell = await readFile(path.join(process.cwd(), "scripts/fullstack.ps1"), "utf8");

    expect(bash).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(bash).toContain("validate_hosted_supabase");
    expect(bash).not.toContain("supabase start");
    expect(bash).not.toContain("supabase stop");
    expect(powershell).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(powershell).toContain("Validate-HostedSupabase");
    expect(powershell).not.toContain("supabase start");
    expect(powershell).not.toContain("supabase stop");
  });
});
