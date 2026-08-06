import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled, adminClient } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("PPID live lifecycle integration", () => {
  it.todo("applies agent config changes immediately without version snapshot");
  it.todo("publishes a skill revision and sees the tool change live");
});
