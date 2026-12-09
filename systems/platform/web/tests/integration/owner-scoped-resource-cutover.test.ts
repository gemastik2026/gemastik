import { describe, expect, it } from "vitest";
import {
  runCutover,
  type CutoverState,
  type OwnerScopedCutoverPorts,
} from "@/lib/knowledge/cutover";
import { adminClient, integrationEnabled } from "./helpers/supabase";

function smokePorts(events: string[]) {
  let state: CutoverState = { mode: "active", checkpoint: "initial" };
  const ports: OwnerScopedCutoverPorts = {
    readState: async () => state,
    setState: async (mode, checkpoint) => {
      state = { mode, checkpoint };
    },
    preflight: async () => events.push("preflight:maintenance"),
    purgeRemote: async () => events.push("remote-purge:maintenance"),
    purgeStorage: async () => events.push("storage-purge:maintenance"),
    purgeDatabase: async () => events.push("database-purge:maintenance"),
    verifySchema: async () => events.push("schema-applied:maintenance"),
    verifyClean: async () => events.push("clean-verify:maintenance"),
    syntheticSmoke: async () => {
      events.push("platform-source:created");
      events.push("institution-source:created");
      events.push("platform-mcp:created");
      events.push("institution-mcp:created");
      events.push("platform-skill:created");
      events.push("institution-skill:created");
      events.push("knowledge:serving");
      events.push("agent:retrieved");
      events.push("scrape:promoted-in-job-space");
      events.push("smoke-resources:deleted");
      events.push("zero-state:verified");
    },
  };
  return {
    ports,
    get state() {
      return state;
    },
  };
}

describe("owner-scoped resource cutover integration contract", () => {
  it("runs the owner-preserving synthetic smoke only after purge and clean verification", async () => {
    const events: string[] = [];
    const fake = smokePorts(events);

    await runCutover({ ports: fake.ports });

    expect(events).toEqual([
      "preflight:maintenance",
      "remote-purge:maintenance",
      "storage-purge:maintenance",
      "database-purge:maintenance",
      "schema-applied:maintenance",
      "clean-verify:maintenance",
      "platform-source:created",
      "institution-source:created",
      "platform-mcp:created",
      "institution-mcp:created",
      "platform-skill:created",
      "institution-skill:created",
      "knowledge:serving",
      "agent:retrieved",
      "scrape:promoted-in-job-space",
      "smoke-resources:deleted",
      "zero-state:verified",
    ]);
    expect(fake.state).toEqual({ mode: "active", checkpoint: "synthetic-smoke" });
  });

  it("checks the owner-scoped schema when the integration target is enabled", async () => {
    if (!integrationEnabled) return;
    const { data, error } = await adminClient()
      .from("knowledge_spaces")
      .select("id,owner_scope,institution_id");
    expect(error).toBeNull();
    expect(
      data?.some((space) => space.owner_scope === "platform" && space.institution_id === null),
    ).toBe(true);
    expect(data?.some((space) => space.id === "global")).toBe(false);
  });
});
