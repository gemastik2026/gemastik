import { describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("global Knowledge cutover contract", () => {
  it("starts from the seeded global control row", async () => {
    const { data, error } = await adminClient()
      .from("knowledge_cutover_state")
      .select("id, mode, checkpoint")
      .eq("id", "global")
      .single();
    expect(error).toBeNull();
    expect(data).toMatchObject({ id: "global", mode: "active" });
  });

  it("keeps the global space seeded", async () => {
    const { data, error } = await adminClient().from("knowledge_spaces").select("id");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: "global" }]);
  });
});

