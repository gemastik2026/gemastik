import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bootstrapPlatformAdmin } from "@/lib/bootstrap/platform-admin";

const workspace = path.resolve(__dirname, "../..");
const tsx = path.resolve(workspace, "../../../../../", "node_modules/.bin/tsx");
const script = path.join(workspace, "scripts/bootstrap-platform-admin.ts");

describe("bootstrap platform admin CLI", () => {
  it("validates an invalid invocation before loading Next's server-only guard", () => {
    let output = "";

    try {
      execFileSync(tsx, [script, "not-an-email"], {
        cwd: workspace,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const failed = error as { stderr?: string };
      output = failed.stderr ?? "";
    }

    expect(output).toContain("Bootstrap failed.");
    expect(output).not.toContain("server-only");
  });

  it("reuses an existing user and promotes its profile without inviting", async () => {
    const listUsers = vi.fn().mockResolvedValue({
      data: { users: [{ id: "user-1", email: "admin@example.go.id" }] },
      error: null,
    });
    const inviteUserByEmail = vi.fn();
    const upsert = vi.fn().mockResolvedValue({ error: null });

    const result = await bootstrapPlatformAdmin(" ADMIN@EXAMPLE.GO.ID ", {
      appUrl: "https://platform.example.go.id",
      createAdminSupabase: () => ({
        auth: { admin: { listUsers, inviteUserByEmail } },
        from: () => ({ upsert }),
      }),
    });

    expect(result).toEqual({ email: "admin@example.go.id", invited: false });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(
      { id: "user-1", email: "admin@example.go.id", global_role: "platform_admin" },
      { onConflict: "id" },
    );
  });
});
