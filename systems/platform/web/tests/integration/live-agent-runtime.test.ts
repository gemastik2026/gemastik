import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationEnabled, adminClient } from "./helpers/supabase";

const suite = integrationEnabled ? describe : describe.skip;

suite("Live agent runtime integration", () => {
  it.todo("loads live agent from workspace snapshot");
  it.todo("knowledge documents are indexed for the agent workspace");
  it.todo("tools reflect current MCP discovery state");
});
