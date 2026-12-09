#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

if (process.env.VERIFY_LOCAL_MIGRATION_UPGRADE !== "true") {
  throw new Error("Set VERIFY_LOCAL_MIGRATION_UPGRADE=true to reset the local Supabase database.");
}

function cli(...args) {
  return execFileSync("npx", ["supabase", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function localEnvironment() {
  const output = cli("status", "-o", "env");
  return Object.fromEntries(
    output
      .trim()
      .split("\n")
      .map((line) => {
        const separator = line.indexOf("=");
        const key = line.slice(0, separator);
        const value = line.slice(separator + 1).replace(/^"|"$/g, "");
        return [key, value];
      }),
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function seedPreSingletonDatabase() {
  const env = localEnvironment();
  const db = createClient(env.API_URL, env.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const suffix = randomUUID();
  const email = `migration-${suffix}@example.invalid`;
  const createdUser = await db.auth.admin.createUser({
    email,
    email_confirm: true,
  });
  if (createdUser.error) throw createdUser.error;
  const actorId = createdUser.data.user.id;
  const profile = await db.from("profiles").upsert({ id: actorId, email });
  if (profile.error) throw profile.error;

  const institution = await db
    .from("institutions")
    .insert({
      name: `Migration Institution ${suffix}`,
      slug: `migration-${suffix}`,
      created_by: actorId,
    })
    .select("id,name")
    .single();
  if (institution.error) throw institution.error;

  const oldAgents = await db
    .from("agents")
    .insert([
      {
        institution_id: institution.data.id,
        name: "Legacy Agent One",
        created_by: actorId,
        updated_by: actorId,
      },
      {
        institution_id: institution.data.id,
        name: "Legacy Agent Two",
        created_by: actorId,
        updated_by: actorId,
      },
    ])
    .select("id");
  if (oldAgents.error) throw oldAgents.error;

  const legacySkill = await db.from("skills").insert({
    institution_id: institution.data.id,
    agent_id: oldAgents.data[0].id,
    name: "Legacy Skill",
  });
  if (legacySkill.error) throw legacySkill.error;

  const config = await db
    .from("web_scrape_configs")
    .insert({
      institution_id: institution.data.id,
      target_agent_id: oldAgents.data[1].id,
      name: "Retained configuration",
      operation: "scrape",
      seed_urls: ["https://example.go.id/"],
      allowed_domains: ["example.go.id"],
      max_document_bytes: 10_485_760,
      timezone: "Asia/Jakarta",
      created_by: actorId,
      updated_by: actorId,
    })
    .select("id")
    .single();
  if (config.error) throw config.error;

  const run = await db
    .from("web_scrape_runs")
    .insert({
      institution_id: institution.data.id,
      config_id: config.data.id,
      config_version: 1,
      config_snapshot: {},
      operation: "scrape",
      trigger: "manual",
      state: "completed",
    })
    .select("id")
    .single();
  if (run.error) throw run.error;

  const item = await db
    .from("web_scrape_items")
    .insert({
      institution_id: institution.data.id,
      config_id: config.data.id,
      canonical_url: "https://example.go.id/",
    })
    .select("id")
    .single();
  if (item.error) throw item.error;

  const candidate = await db
    .from("web_scrape_item_revisions")
    .insert({
      institution_id: institution.data.id,
      item_id: item.data.id,
      run_id: run.data.id,
      canonical_url: "https://example.go.id/",
      final_url: "https://example.go.id/",
      media_type: "text/html",
      byte_size: 128,
      raw_checksum: "a".repeat(64),
      normalized_checksum: "b".repeat(64),
      original_storage_key: `${institution.data.id}/migration/original`,
      candidate_workspace_key: "c".repeat(64),
      candidate_document_key: "d".repeat(64),
      state: "ready_for_review",
    })
    .select("id")
    .single();
  if (candidate.error) throw candidate.error;

  return {
    db,
    institution: institution.data,
    actorId,
    oldAgentIds: oldAgents.data.map(({ id }) => id),
    configId: config.data.id,
    runId: run.data.id,
    candidateId: candidate.data.id,
  };
}

try {
  cli("db", "reset", "--local", "--no-seed", "--version", "20260725160000");
  const fixture = await seedPreSingletonDatabase();
  cli("migration", "up", "--local");

  const agents = await fixture.db
    .from("agents")
    .select("id,name,created_by,updated_by")
    .eq("institution_id", fixture.institution.id);
  assert(!agents.error, agents.error?.message ?? "Agent query failed.");
  assert(agents.data.length === 1, "Migration did not leave exactly one agent.");
  assert(
    agents.data[0].name === fixture.institution.name,
    "Replacement agent name differs from institution name.",
  );
  assert(
    agents.data[0].created_by === fixture.actorId && agents.data[0].updated_by === fixture.actorId,
    "Replacement creator fields differ from institution creator.",
  );
  assert(!fixture.oldAgentIds.includes(agents.data[0].id), "A legacy agent was retained.");

  const config = await fixture.db
    .from("web_scrape_configs")
    .select("target_agent_id")
    .eq("id", fixture.configId)
    .single();
  assert(!config.error, config.error?.message ?? "Config query failed.");
  assert(
    config.data.target_agent_id === agents.data[0].id,
    "Scrape config was not repointed to the replacement agent.",
  );

  const run = await fixture.db
    .from("web_scrape_runs")
    .select("id")
    .eq("id", fixture.runId)
    .single();
  assert(!run.error && run.data.id === fixture.runId, "Scrape run was not retained.");

  const candidate = await fixture.db
    .from("web_scrape_item_revisions")
    .select("id,state")
    .eq("id", fixture.candidateId)
    .single();
  assert(
    !candidate.error &&
      candidate.data.id === fixture.candidateId &&
      candidate.data.state === "ready_for_review",
    "Scrape candidate was not retained.",
  );

  const skills = await fixture.db
    .from("skills")
    .select("id")
    .eq("institution_id", fixture.institution.id);
  assert(!skills.error && skills.data.length === 0, "Legacy agent skills were retained.");

  const duplicate = await fixture.db.from("agents").insert({
    institution_id: fixture.institution.id,
    name: "Forbidden second agent",
    created_by: fixture.actorId,
    updated_by: fixture.actorId,
  });
  assert(duplicate.error?.code === "23505", "A second agent was not rejected.");
} finally {
  cli("db", "reset", "--local", "--no-seed");
}
