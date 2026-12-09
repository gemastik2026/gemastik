import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { bootstrapPlatformAdmin } from "@/lib/bootstrap/platform-admin";

const workspace = path.resolve(__dirname, "../..");
const tsx = path.resolve(workspace, "../../../", "node_modules/tsx/dist/cli.mjs");
const script = path.join(workspace, "scripts/bootstrap-platform-admin.ts");

describe("bootstrap platform admin CLI", () => {
  it("validates an invalid invocation without a server runtime", () => {
    let output = "";

    try {
      execFileSync(process.execPath, [tsx, script, "not-an-email"], {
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

  it("promotes an existing user without creating an account", async () => {
    const listUsers = vi.fn().mockResolvedValue({
      data: { users: [{ id: "user-1", email: "admin@example.go.id" }] },
      error: null,
    });
    const upsert = vi.fn().mockResolvedValue({ error: null });

    const result = await bootstrapPlatformAdmin(" ADMIN@EXAMPLE.GO.ID ", {
      createAdminSupabase: () => ({
        auth: { admin: { listUsers } },
        from: () => ({ upsert }),
      }),
    });

    expect(result).toEqual({ email: "admin@example.go.id", invited: false });
    expect(upsert).toHaveBeenCalledWith(
      { id: "user-1", email: "admin@example.go.id", global_role: "platform_admin" },
      { onConflict: "id" },
    );
  });

  it("refuses to promote an account that does not exist", async () => {
    const listUsers = vi.fn().mockResolvedValue({
      data: { users: [] },
      error: null,
    });
    const upsert = vi.fn();

    await expect(
      bootstrapPlatformAdmin("missing@example.go.id", {
        createAdminSupabase: () => ({
          auth: { admin: { listUsers } },
          from: () => ({ upsert }),
        }),
      }),
    ).rejects.toThrow("Unable to find user.");
    expect(upsert).not.toHaveBeenCalled();
  });
});
