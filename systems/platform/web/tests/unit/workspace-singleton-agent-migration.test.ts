import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20260725170000_workspace_singleton_agent.sql"),
  "utf8",
).toLowerCase();

describe("workspace singleton agent migration", () => {
  it("repoints restrictive scrape references before deleting old agents", () => {
    const map = sql.indexOf("create temporary table workspace_agent_replacements");
    const replacements = sql.indexOf("insert into public.agents");
    const repoint = sql.indexOf("update public.web_scrape_configs");
    const removeOld = sql.indexOf("delete from public.agents");
    const unique = sql.indexOf("agents_one_per_institution_key");

    expect(map).toBeGreaterThan(-1);
    expect(replacements).toBeGreaterThan(map);
    expect(repoint).toBeGreaterThan(replacements);
    expect(removeOld).toBeGreaterThan(repoint);
    expect(unique).toBeGreaterThan(removeOld);
    expect(sql).toContain("md5('workspace-agent:' || institution.id::text)");
    expect(sql).toContain("substr(digest.hex, 9, 4) || '-5'");
    expect(sql).toContain("substr(digest.hex, 14, 3) || '-a'");
  });

  it("aligns names and creates one trigger agent with the institution creator", () => {
    expect(sql).toContain("char_length(trim(name)) between 2 and 160");
    expect(sql).toContain("create or replace function private.create_default_workspace_agent()");
    expect(sql).toContain("values (new.id, new.name, new.created_by, new.created_by)");
    expect(sql).toContain("create trigger institutions_create_default_agent");
    expect(sql).toContain("after insert on public.institutions");
  });
});
