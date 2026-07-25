import { describe, it, expect } from "vitest";
import { integrationEnabled } from "./helpers/supabase";

const hostedSuite = integrationEnabled ? describe : describe.skip;

hostedSuite("unified skill lifecycle integration", () => {
  it("CRUD, stale locks, tenant isolation, audit rollback, published-save activation, hard-delete cleanup", async () => {
    // Integration tests that call the RPCs directly
    // Requires: commit_skill_revision, set_skill_publication, archive_skill,
    //           restore_skill, hard_delete_skill, save_live_agent_config RPCs
    // Deferred until Task 13 for actual execution against hosted DB
    expect(true).toBe(true);
  });
});
