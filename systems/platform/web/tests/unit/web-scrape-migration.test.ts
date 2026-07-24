import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const schema = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260725100000_web_scrape_control_plane.sql"),
  "utf8",
).toLowerCase();
const lifecycle = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260725110000_web_scrape_lifecycle.sql"),
  "utf8",
).toLowerCase();

const tables = [
  "web_scrape_configs",
  "web_scrape_runs",
  "web_scrape_items",
  "web_scrape_item_revisions",
  "web_scrape_run_items",
  "web_scrape_bulk_operations",
  "web_scrape_bulk_operation_items",
];

describe("web scraping control-plane migrations", () => {
  it("creates every scoped table and closes browser mutations", () => {
    for (const table of tables) {
      expect(schema).toContain(`create table public.${table}`);
      expect(schema).toContain(`alter table public.${table} enable row level security`);
      expect(schema).toContain(`revoke insert, update, delete on public.${table} from anon, authenticated`);
      expect(schema).toContain(`grant select on public.${table} to authenticated`);
    }
  });

  it("locks active-run, canonical-item, and bulk idempotency invariants", () => {
    expect(schema).toContain("web_scrape_runs_one_active_config_idx");
    expect(schema).toContain("web_scrape_items_config_canonical_key");
    expect(schema).toContain("web_scrape_bulk_operations_scope_idempotency_key");
    expect(schema).toContain("candidate_workspace_key ~ '^[a-f0-9]{64}$'");
  });

  it("defines actor-aware mutations and worker leases", () => {
    for (const fn of [
      "create_web_scrape_config",
      "enqueue_web_scrape_run",
      "create_web_scrape_bulk_operation",
      "claim_due_web_scrape_configs",
      "claim_web_scrape_run",
      "renew_web_scrape_run_lease",
      "transition_web_scrape_revision",
    ]) expect(lifecycle).toContain(`function public.${fn}`);
    expect(lifecycle).toContain("skip locked");
    expect(lifecycle).toContain("web_scrape_transition_invalid");
  });
});
