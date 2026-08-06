import { describe, expect, it } from "vitest";
import {
  OWNER_SCOPED_CUTOVER_PHASES,
  assertConfirmedRemoteDeletion,
  runCutover,
  verifyOwnerScopedResources,
  type CutoverState,
  type OwnerScopedCutoverPorts,
} from "@/lib/knowledge/cutover";

function ports(
  initial: CutoverState = { mode: "active", checkpoint: "initial" },
  overrides: Partial<OwnerScopedCutoverPorts> = {},
) {
  const calls: string[] = [];
  let state = initial;
  const base: OwnerScopedCutoverPorts = {
    readState: async () => state,
    setState: async (mode, checkpoint) => {
      state = { mode, checkpoint };
      calls.push(`state:${mode}:${checkpoint}`);
    },
    preflight: async () => calls.push("preflight"),
    purgeRemote: async () => calls.push("remote-purge"),
    purgeStorage: async () => calls.push("storage-purge"),
    purgeDatabase: async () => calls.push("database-purge"),
    verifySchema: async () => calls.push("schema-applied"),
    verifyClean: async () => calls.push("clean-verify"),
    syntheticSmoke: async () => calls.push("synthetic-smoke"),
    ...overrides,
  };
  return { base, calls, get state() { return state; } };
}

describe("owner-scoped cutover", () => {
  it("keeps the destructive phases ordered and activates only after smoke", async () => {
    const fake = ports();

    await runCutover({ ports: fake.base });

    expect(OWNER_SCOPED_CUTOVER_PHASES).toEqual([
      "maintenance",
      "preflight",
      "remote-purge",
      "storage-purge",
      "database-purge",
      "schema-applied",
      "clean-verify",
      "synthetic-smoke",
    ]);
    expect(fake.calls.filter((call) => !call.startsWith("state:")).slice(0, 7)).toEqual([
      "preflight",
      "remote-purge",
      "storage-purge",
      "database-purge",
      "schema-applied",
      "clean-verify",
      "synthetic-smoke",
    ]);
    expect(fake.state).toEqual({ mode: "active", checkpoint: "synthetic-smoke" });
  });

  it("persists the failed remote phase and leaves maintenance enabled", async () => {
    const fake = ports(
      { mode: "active", checkpoint: "initial" },
      { purgeRemote: async () => { throw new Error("REMOTE_DELETE_NOT_CONFIRMED"); } },
    );

    await expect(runCutover({ phase: "remote-purge", ports: fake.base }))
      .rejects.toThrow("REMOTE_DELETE_NOT_CONFIRMED");

    expect(fake.state).toMatchObject({
      mode: "maintenance",
      checkpoint: "remote-purge",
    });
  });

  it("resumes after a completed checkpoint without rerunning older purges", async () => {
    const fake = ports({ mode: "maintenance", checkpoint: "storage-purge" });

    await runCutover({ phase: "clean-verify", ports: fake.base });

    expect(fake.calls.filter((call) => !call.startsWith("state:"))).toEqual([
      "database-purge",
      "schema-applied",
      "clean-verify",
    ]);
  });

  it("runs the schema verifier after the migration checkpoint", async () => {
    const fake = ports({ mode: "maintenance", checkpoint: "owner-scoped-resource-cutover-complete" });

    await runCutover({ phase: "schema-applied", ports: fake.base });

    expect(fake.calls.filter((call) => !call.startsWith("state:"))).toEqual(["schema-applied"]);
  });

  it("keeps maintenance on synthetic-smoke failure and never activates early", async () => {
    const fake = ports(
      { mode: "maintenance", checkpoint: "synthetic-smoke" },
      { syntheticSmoke: async () => { throw new Error("SYNTHETIC_SMOKE_FAILED"); } },
    );

    await expect(runCutover({ phase: "synthetic-smoke", ports: fake.base }))
      .rejects.toThrow("SYNTHETIC_SMOKE_FAILED");

    expect(fake.state).toEqual({ mode: "maintenance", checkpoint: "synthetic-smoke" });
    expect(fake.calls).not.toContain("state:active:synthetic-smoke");
  });

  it("keeps maintenance enabled while synthetic smoke is executing", async () => {
    let observedState: CutoverState | null = null;
    const fake = ports(
      { mode: "maintenance", checkpoint: "clean-verify" },
      {
        syntheticSmoke: async () => {
          observedState = await fake.base.readState();
        },
      },
    );

    await runCutover({ phase: "synthetic-smoke", ports: fake.base });

    expect(observedState).toEqual({
      mode: "maintenance",
      checkpoint: "synthetic-smoke",
    });
    expect(fake.state).toEqual({ mode: "active", checkpoint: "synthetic-smoke" });
  });

  it("does not activate when a verifier fails and persists clean-verify maintenance", async () => {
    const fake = ports(
      { mode: "active", checkpoint: "synthetic-smoke" },
      { verifyClean: async () => { throw new Error("CUTOVER_NOT_CLEAN"); } },
    );

    await expect(verifyOwnerScopedResources(fake.base)).rejects.toThrow("CUTOVER_NOT_CLEAN");

    expect(fake.state).toEqual({ mode: "maintenance", checkpoint: "clean-verify" });
  });
});

describe("remote deletion confirmation", () => {
  it("accepts only deleted or NOT_FOUND confirmation", () => {
    expect(() => assertConfirmedRemoteDeletion("deleted")).not.toThrow();
    expect(() => assertConfirmedRemoteDeletion("not_found")).not.toThrow();
    expect(() => assertConfirmedRemoteDeletion("timeout" as never))
      .toThrow("REMOTE_DELETE_NOT_CONFIRMED");
  });
});
