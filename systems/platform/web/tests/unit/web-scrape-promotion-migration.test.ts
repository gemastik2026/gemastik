import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sourceKindSql = readFileSync(resolve(
  process.cwd(),
  "supabase/migrations/20260725115000_web_source_kind.sql",
), "utf8").toLowerCase();
const sql = readFileSync(resolve(
  process.cwd(),
  "supabase/migrations/20260725120000_web_scrape_promotion.sql",
), "utf8").toLowerCase();

describe("web scrape promotion migration", () => {
  it("adds a stored web source and availability-first promotion RPCs", () => {
    expect(sourceKindSql).toContain("alter type public.source_kind add value 'web'");
    expect(sql).toContain("function public.prepare_web_scrape_promotion");
    expect(sql).toContain("function public.complete_web_scrape_keep");
    expect(sql).toContain("function public.claim_web_scrape_bulk_operation");
    expect(sql).toContain("function public.update_web_scrape_bulk_progress");
    expect(sql).toContain("function public.claim_expired_web_scrape_revisions");
    expect(sql).toContain("function public.create_web_scrape_rescrape_run");
    expect(sql).toContain("for update");
    expect(sql).toContain("web_scrape_candidate_not_ready");
    expect(sql).not.toContain("active_revision_id = null");
  });
});
