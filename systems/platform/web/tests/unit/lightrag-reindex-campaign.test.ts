import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = () =>
  readFileSync(
    resolve(process.cwd(), "supabase/migrations/20260728090000_lightrag_full_reindex_campaign.sql"),
    "utf8",
  ).toLowerCase();

describe("LightRAG reindex campaign migration", () => {
  it("creates campaign tables and types", () => {
    const sql = migration();
    expect(sql).toContain("create table public.lightrag_reindex_campaigns");
    expect(sql).toContain("create table public.lightrag_reindex_campaign_items");
  });

  it("defines item_kind constraint with knowledge, web_candidate, attachment", () => {
    const sql = migration();
    expect(sql).toContain("'knowledge','web_candidate','attachment'");
  });

  it("creates all required RPCs", () => {
    const sql = migration();
    expect(sql).toContain("begin_lightrag_reindex_campaign");
    expect(sql).toContain("complete_lightrag_reindex_item");
    expect(sql).toContain("fail_lightrag_reindex_item");
    expect(sql).toContain("accept_lightrag_reindex_campaign");
    expect(sql).toContain("rollback_lightrag_reindex_campaign");
  });

  it("grants execute to service_role and denies anon/authenticated", () => {
    const sql = migration();
    expect(sql).toContain("grant execute");
    expect(sql).toMatch(
      /grant execute on function public\.begin_lightrag_reindex_campaign\(text\) to service_role/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.complete_lightrag_reindex_item\(uuid, uuid, text\) to service_role/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.fail_lightrag_reindex_item\(uuid, uuid, text\) to service_role/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.accept_lightrag_reindex_campaign\(uuid\) to service_role/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.rollback_lightrag_reindex_campaign\(uuid\) to service_role/,
    );
  });

  it("does not expose tables or functions to browser roles", () => {
    const sql = migration();
    expect(sql).toContain(
      "revoke all on public.lightrag_reindex_campaigns, public.lightrag_reindex_campaign_items from public, anon, authenticated",
    );
    expect(sql).toContain("revoke all on function public.begin_lightrag_reindex_campaign");
    expect(sql).toContain("revoke all on function public.complete_lightrag_reindex_item");
    expect(sql).toContain("revoke all on function public.fail_lightrag_reindex_item");
    expect(sql).toContain("revoke all on function public.accept_lightrag_reindex_campaign");
    expect(sql).toContain("revoke all on function public.rollback_lightrag_reindex_campaign");
    const grantLines = sql.split("\n").filter((l) => l.trimStart().startsWith("grant"));
    for (const line of grantLines) {
      expect(line).not.toMatch(/\bto\s+(public|anon|authenticated)\b/);
    }
  });

  it("enables row level security on both tables", () => {
    const sql = migration();
    expect(sql).toContain(
      "alter table public.lightrag_reindex_campaigns enable row level security",
    );
    expect(sql).toContain(
      "alter table public.lightrag_reindex_campaign_items enable row level security",
    );
  });

  it("defines pipeline hash checks with regex", () => {
    const sql = migration();
    expect(sql).toMatch(/old_pipeline_hash.*check.*\^\[a-f0-9\]\{64\}\$/);
    expect(sql).toMatch(/new_pipeline_hash.*check.*\^\[a-f0-9\]\{64\}\$/);
  });

  it("has unique constraint on campaign_id, item_kind, source_ref", () => {
    const sql = migration();
    expect(sql).toContain("unique (campaign_id, item_kind, source_ref)");
  });
});
