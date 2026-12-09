import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function enforcementSql() {
  const directory = path.join(process.cwd(), "supabase/migrations");
  const filename = fs
    .readdirSync(directory)
    .find((name) => name.endsWith("_knowledge_snapshot_ingestion_enforcement.sql"));
  expect(filename, "enforcement migration exists").toBeDefined();
  return fs.readFileSync(path.join(directory, filename!), "utf8");
}

const LEGACY_NAMES = [
  "create_knowledge_revision",
  "reindex_knowledge_source",
  "retry_knowledge_source",
  "retry_knowledge_index",
] as const;

describe("knowledge snapshot ingestion enforcement migration", () => {
  it("drops reindex_knowledge_source before create_knowledge_revision", () => {
    const sql = enforcementSql();
    const reindexDrop = sql.indexOf(
      "drop function public.reindex_knowledge_source(uuid, uuid, uuid)",
    );
    const createDrop = sql.indexOf(
      "drop function public.create_knowledge_revision(uuid, uuid, uuid)",
    );
    expect(reindexDrop).toBeGreaterThan(-1);
    expect(createDrop).toBeGreaterThan(reindexDrop);
  });

  it("drops retry_knowledge_source and retry_knowledge_index without cascade", () => {
    const sql = enforcementSql();
    expect(sql).toContain("drop function public.retry_knowledge_source(uuid, uuid, uuid)");
    expect(sql).toContain("drop function public.retry_knowledge_index(uuid, uuid)");
    expect(sql).not.toMatch(
      /drop function public\.retry_knowledge_source\(uuid, uuid, uuid\)\s+cascade/i,
    );
    expect(sql).not.toMatch(/drop function public\.retry_knowledge_index\(uuid, uuid\)\s+cascade/i);
  });

  it("never recreates a legacy function as create or replace", () => {
    const sql = enforcementSql();
    for (const name of LEGACY_NAMES) {
      expect(sql).not.toMatch(new RegExp(`create or replace function public\\.${name}\\(`));
    }
  });

  it("keeps the four legacy functions out of the create-form", () => {
    const sql = enforcementSql();
    expect(sql).not.toMatch(
      /create (or replace )?function public\.(create_knowledge_revision|reindex_knowledge_source|retry_knowledge_source|retry_knowledge_index)\(/,
    );
  });

  it("drops no knowledge_source_revisions column", () => {
    const sql = enforcementSql();
    expect(sql).not.toMatch(/alter table public\.knowledge_source_revisions\s+drop column/i);
    expect(sql).not.toMatch(/alter table knowledge_source_revisions\s+drop column/i);
  });

  it("does not delete revision or source rows and leaves the fallback alone", () => {
    const sql = enforcementSql();
    expect(sql).not.toMatch(/delete from public\.knowledge_source_revisions/i);
    expect(sql).not.toMatch(/delete from public\.knowledge_sources/i);
    expect(sql).not.toContain("isLegacyIngestionFallback");
  });

  it("re-affirms service_role grants for the complete-payload functions", () => {
    const sql = enforcementSql();
    expect(sql).toMatch(
      /grant execute on function public\.approve_knowledge_parse_draft\([^)]*\) to service_role/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.create_knowledge_text_source_with_snapshot\([^)]*\) to service_role/,
    );
    expect(sql).toMatch(
      /grant execute on function public\.create_knowledge_url_source_with_snapshot\([^)]*\) to service_role/,
    );
  });
});
