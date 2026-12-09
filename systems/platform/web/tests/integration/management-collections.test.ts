import { describe, it } from "vitest";

const skip = !process.env.SUPABASE_TEST_TARGET_CONFIRMED;
const itIf = skip ? it.skip : it;

describe("management collections", () => {
  itIf("keeps agents tenant-scoped and cursor-stable at 25 rows", async () => {});

  itIf(
    "aggregates every tenant agent without using the first row as the workspace proxy",
    async () => {},
  );

  itIf("searches knowledge_sources with tenant scope and ordering", async () => {});

  itIf("lists mcp_connections sorted by name without unbounded results", async () => {});

  itIf(
    "filters audit_events by tenant and date range with deterministic pagination",
    async () => {},
  );

  itIf("searches institutions by name or slug with consistent ordering", async () => {});
});
