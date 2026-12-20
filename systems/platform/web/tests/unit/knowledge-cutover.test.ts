import { describe, expect, it } from "vitest";
import {
  OWNER_SCOPED_CUTOVER_PHASES,
  assertConfirmedRemoteDeletion,
  buildOwnerScopedIndexedDocumentRow,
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
    readState: () => Promise.resolve(state),
    setState: (mode, checkpoint) => {
      try {
        state = { mode, checkpoint };
        calls.push(`state:${mode}:${checkpoint}`);
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
      return Promise.resolve();
    },
    preflight: () => {
      calls.push("preflight");
      return Promise.resolve();
    },
    purgeRemote: () => {
      calls.push("remote-purge");
      return Promise.resolve();
    },
    purgeStorage: () => {
      calls.push("storage-purge");
      return Promise.resolve();
    },
    purgeDatabase: () => {
      calls.push("database-purge");
      return Promise.resolve();
    },
    verifySchema: () => {
      calls.push("schema-applied");
      return Promise.resolve();
    },
    verifyClean: () => {
      calls.push("clean-verify");
      return Promise.resolve();
    },
    syntheticSmoke: () => {
      calls.push("synthetic-smoke");
      return Promise.resolve();
    },
    ...overrides,
  };
  return {
    base,
    calls,
    get state() {
      return state;
    },
  };
}

describe("owner-scoped cutover", () => {
  it("builds indexed smoke rows with a complete immutable artifact reference", () => {
    expect(
      buildOwnerScopedIndexedDocumentRow({
        id: "70000000-0000-4000-8000-000000000001",
        spaceId: "70000000-0000-4000-8000-000000000002",
        sourceId: "70000000-0000-4000-8000-000000000003",
        revisionId: "70000000-0000-4000-8000-000000000004",
        workspaceKey: "1".repeat(64),
        documentKey: "2".repeat(64),
        contentChecksum: "3".repeat(64),
        pipelineHash: "4".repeat(64),
        storagePath:
          "platform/70000000-0000-4000-8000-000000000003/revisions/70000000-0000-4000-8000-000000000004.txt",
      }),
    ).toEqual({
      id: "70000000-0000-4000-8000-000000000001",
      knowledge_space_id: "70000000-0000-4000-8000-000000000002",
      source_id: "70000000-0000-4000-8000-000000000003",
      revision_id: "70000000-0000-4000-8000-000000000004",
      workspace_key: "1".repeat(64),
      document_key: "2".repeat(64),
      content_checksum: "3".repeat(64),
      pipeline_hash: "4".repeat(64),
      artifact_bucket: "knowledge-files",
      artifact_storage_key:
        "platform/70000000-0000-4000-8000-000000000003/revisions/70000000-0000-4000-8000-000000000004.txt",
      artifact_media_type: "text/plain",
      artifact_checksum: "3".repeat(64),
    });
  });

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
      {
        purgeRemote: () => {
          try {
            throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
          } catch (__error) {
            return Promise.reject(
              __error instanceof Error
                ? __error
                : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
            );
          }
        },
      },
    );

    await expect(runCutover({ phase: "remote-purge", ports: fake.base })).rejects.toThrow(
      "REMOTE_DELETE_NOT_CONFIRMED",
    );

    expect(fake.state).toMatchObject({
      mode: "maintenance",
      checkpoint: "remote-purge",
    });
  });

  it("preserves structured service errors in phase failures", async () => {
    const fake = ports(
      { mode: "maintenance", checkpoint: "clean-verify" },
      {
        syntheticSmoke: () => {
          try {
            throw { code: "PGRST202", message: "function signature mismatch" };
          } catch (__error) {
            return Promise.reject(
              __error instanceof Error
                ? __error
                : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
            );
          }
        },
      },
    );

    await expect(runCutover({ phase: "synthetic-smoke", ports: fake.base })).rejects.toThrow(
      "CUTOVER_PHASE_FAILED:synthetic-smoke:PGRST202:function signature mismatch",
    );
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
    const fake = ports({
      mode: "maintenance",
      checkpoint: "owner-scoped-resource-cutover-complete",
    });

    await runCutover({ phase: "schema-applied", ports: fake.base });

    expect(fake.calls.filter((call) => !call.startsWith("state:"))).toEqual(["schema-applied"]);
  });

  it("keeps maintenance on synthetic-smoke failure and never activates early", async () => {
    const fake = ports(
      { mode: "maintenance", checkpoint: "synthetic-smoke" },
      {
        syntheticSmoke: () => {
          try {
            throw new Error("SYNTHETIC_SMOKE_FAILED");
          } catch (__error) {
            return Promise.reject(
              __error instanceof Error
                ? __error
                : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
            );
          }
        },
      },
    );

    await expect(runCutover({ phase: "synthetic-smoke", ports: fake.base })).rejects.toThrow(
      "SYNTHETIC_SMOKE_FAILED",
    );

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
      {
        verifyClean: () => {
          try {
            throw new Error("CUTOVER_NOT_CLEAN");
          } catch (__error) {
            return Promise.reject(
              __error instanceof Error
                ? __error
                : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
            );
          }
        },
      },
    );

    await expect(verifyOwnerScopedResources(fake.base)).rejects.toThrow("CUTOVER_NOT_CLEAN");

    expect(fake.state).toEqual({ mode: "maintenance", checkpoint: "clean-verify" });
  });
});

describe("remote deletion confirmation", () => {
  it("accepts only deleted or NOT_FOUND confirmation", () => {
    expect(() => {
      assertConfirmedRemoteDeletion("deleted");
    }).not.toThrow();
    expect(() => {
      assertConfirmedRemoteDeletion("not_found");
    }).not.toThrow();
    expect(() => {
      assertConfirmedRemoteDeletion("timeout");
    }).toThrow("REMOTE_DELETE_NOT_CONFIRMED");
  });
});
