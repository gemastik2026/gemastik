import { describe, expect, it } from "vitest";
import {
  assertConfirmedRemoteDeletion,
  runGlobalKnowledgeCutover,
  type CutoverState,
  type GlobalCutoverPorts,
} from "@/lib/knowledge/cutover";

function ports(overrides: Partial<GlobalCutoverPorts> = {}) {
  const calls: string[] = [];
  let state: CutoverState = { mode: "active", checkpoint: "initial" };
  const base: GlobalCutoverPorts = {
    readState: async () => state,
    setState: async (mode, checkpoint) => {
      state = { mode, checkpoint };
      calls.push(`${mode}:${checkpoint}`);
    },
    preflight: async () => calls.push("preflight"),
    purgeRemote: async () => calls.push("remote"),
    purgeStorage: async () => calls.push("storage"),
    purgeDatabase: async () => calls.push("database"),
    verifySchema: async () => calls.push("schema"),
    verifyClean: async () => calls.push("clean"),
    syntheticSmoke: async () => calls.push("smoke"),
    ...overrides,
  };
  return { base, calls, get state() { return state; } };
}

describe("runGlobalKnowledgeCutover", () => {
  it("enters maintenance before any destructive phase and activates only after smoke", async () => {
    const fake = ports();
    const result = await runGlobalKnowledgeCutover(fake.base);
    expect(fake.calls.slice(0, 2)).toEqual(["maintenance:maintenance", "preflight"]);
    expect(fake.state).toEqual({ mode: "active", checkpoint: "synthetic-smoke" });
    expect(result.completed).toHaveLength(8);
  });

  it("resumes from the last completed checkpoint", async () => {
    const fake = ports();
    fake.base.readState = async () => ({ mode: "maintenance", checkpoint: "storage-purge" });
    await runGlobalKnowledgeCutover(fake.base);
    expect(fake.calls).toEqual([
      "maintenance:maintenance", "database", "maintenance:database-purge",
      "schema", "maintenance:schema-applied", "clean", "maintenance:clean-verify",
      "active:clean-verify",
      "smoke", "maintenance:synthetic-smoke", "active:synthetic-smoke",
    ]);
  });

  it("keeps maintenance and records a failed phase", async () => {
    const fake = ports({ purgeStorage: async () => { throw new Error("bucket not empty"); } });
    await expect(runGlobalKnowledgeCutover(fake.base)).rejects.toMatchObject({
      code: "CUTOVER_PHASE_FAILED", phase: "storage-purge",
    });
    expect(fake.state).toEqual({ mode: "maintenance", checkpoint: "failed:storage-purge" });
  });

  it("retries only synthetic smoke after a failed smoke checkpoint", async () => {
    const fake = ports();
    fake.base.readState = async () => ({ mode: "maintenance", checkpoint: "failed:synthetic-smoke" });
    await runGlobalKnowledgeCutover(fake.base);
    expect(fake.calls).toEqual([
      "maintenance:maintenance",
      "active:clean-verify",
      "smoke",
      "maintenance:synthetic-smoke",
      "active:synthetic-smoke",
    ]);
  });
});

describe("remote deletion", () => {
  it("accepts only a confirmed deletion or NOT_FOUND", () => {
    expect(() => assertConfirmedRemoteDeletion("deleted")).not.toThrow();
    expect(() => assertConfirmedRemoteDeletion("not_found")).not.toThrow();
    expect(() => assertConfirmedRemoteDeletion("timeout" as never)).toThrow("REMOTE_DELETE_NOT_CONFIRMED");
  });
});
