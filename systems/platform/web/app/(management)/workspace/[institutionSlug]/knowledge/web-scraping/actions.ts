"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getWorkspaceAgent, WorkspaceAgentInvariantError } from "@/lib/agents/workspace-agent";
import { createWebScrapeRepository } from "@/lib/web-scraping/repository";
import { scrapeConfigInputSchema } from "@/lib/web-scraping/schema";
import { promoteCandidate } from "@/lib/web-scraping/moderation";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";
import { indexRevisionForScopes } from "@/lib/lightrag/lifecycle";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import {
  managementFailure,
  managementSuccess,
  type ManagementActionResult,
} from "@/lib/management/action-result";

function refresh(slug: string) {
  revalidatePath(`/workspace/${slug}/knowledge/web-scraping`);
}

export async function createConfigurationAction(
  institutionSlug: string,
  input: unknown,
): Promise<ManagementActionResult<{ id: string }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = scrapeConfigInputSchema.safeParse(input);
  if (!parsed.success) {
    return managementFailure(
      "validation",
      "Periksa konfigurasi web scraping.",
      { fieldErrors: parsed.error.flatten().fieldErrors },
    );
  }

  try {
    const agent = await getWorkspaceAgent(membership.institutionId);
    const id = await createWebScrapeRepository().createConfig({
      actorId: actor.id,
      institutionId: membership.institutionId,
      config: { ...parsed.data, targetAgentId: agent.id },
    });
    refresh(institutionSlug);
    return managementSuccess("Konfigurasi web scraping dibuat.", { id });
  } catch (error) {
    if (error instanceof WorkspaceAgentInvariantError) {
      return managementFailure(
        "blocked",
        `Workspace harus memiliki tepat satu agent; ditemukan ${error.count}.`,
      );
    }
    return managementFailure(
      "unavailable",
      "Konfigurasi tidak dapat dibuat. Input Anda tetap tersedia.",
    );
  }
}

export async function runNowAction(institutionSlug: string, configId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repo = createWebScrapeRepository();
  await repo.enqueueRun({
    actorId: actor.id,
    institutionId: membership.institutionId,
    configId,
    trigger: "manual",
  });
  refresh(institutionSlug);
}

export async function pauseConfigurationAction(institutionSlug: string, configId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repo = createWebScrapeRepository();
  await repo.updateConfigState({ configId, actorId: actor.id, institutionId: membership.institutionId, state: "paused" });
  refresh(institutionSlug);
}

export async function disableConfigurationAction(institutionSlug: string, configId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repo = createWebScrapeRepository();
  await repo.updateConfigState({ configId, actorId: actor.id, institutionId: membership.institutionId, state: "disabled" });
  refresh(institutionSlug);
}

export async function cancelRunAction(institutionSlug: string, runId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repo = createWebScrapeRepository();
  await repo.cancelRun({ actorId: actor.id, institutionId: membership.institutionId, runId });
  refresh(institutionSlug);
}

export async function retryRunItemAction(institutionSlug: string, runId: string, itemId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repo = createWebScrapeRepository();
  await repo.transitionRevision({
    revisionId: itemId, workerId: actor.id,
    expectedState: "failed", nextState: "retrying",
  });
  refresh(institutionSlug);
}

export async function scrapeSelectedDiscoveriesAction(
  institutionSlug: string,
  configId: string,
  parentRunId: string,
  urls: string[],
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  if (!urls.length) throw new Error("Pilih setidaknya satu hasil Map.");
  const repo = createWebScrapeRepository();
  await repo.enqueueRun({
    actorId: actor.id,
    institutionId: membership.institutionId,
    configId,
    trigger: "map_selection",
    selectedUrls: urls,
    parentRunId,
  });
  refresh(institutionSlug);
}

type CandidateRow = {
  id: string;
  institution_id: string;
  run_id: string;
  state: string;
  media_type: string;
  raw_checksum: string;
  normalized_checksum: string;
  byte_size: number;
  original_storage_key: string;
  normalized_storage_key: string | null;
  derivative_storage_key: string | null;
  canonical_url: string;
};

/** Promote reviewed candidates one-at-a-time so Keep is transactional at the
 * candidate boundary and a partial selection is clearly reportable. */
export async function keepScrapeCandidatesAction(
  institutionSlug: string,
  candidateRevisionIds: string[],
): Promise<ManagementActionResult<{ sourceIds: string[]; revisionIds: string[] }>> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  if (!candidateRevisionIds.length || candidateRevisionIds.length > 100) {
    return managementFailure("validation", "Pilih antara 1 dan 100 kandidat.");
  }
  const db = createAdminSupabase();
  const selected = [...new Set(candidateRevisionIds)];
  const result = await db.from("web_scrape_item_revisions")
    .select("id,institution_id,run_id,state,media_type,raw_checksum,normalized_checksum,byte_size,original_storage_key,normalized_storage_key,derivative_storage_key,canonical_url")
    .eq("institution_id", membership.institutionId)
    .in("id", selected);
  if (result.error || result.data?.length !== selected.length
    || result.data.some((row) => row.state !== "ready_for_review")) {
    return managementFailure("validation", "Kandidat tidak lagi siap untuk ditinjau.");
  }

  const env = serverEnv();
  const workerId = `web-scrape-keep-${crypto.randomUUID()}`;
  const sourceIds: string[] = [];
  const revisionIds: string[] = [];
  try {
    for (const candidate of result.data as CandidateRow[]) {
      const run = await db.from("web_scrape_runs")
        .select("config_id").eq("id", candidate.run_id)
        .eq("institution_id", membership.institutionId).single();
      if (run.error) throw run.error;
      const config = await db.from("web_scrape_configs")
        .select("target_agent_id").eq("id", run.data.config_id)
        .eq("institution_id", membership.institutionId).single();
      if (config.error) throw config.error;
      const promoted = await promoteCandidate({
        actorId: actor.id,
        institutionId: membership.institutionId,
        candidateRevisionId: candidate.id,
        workerId,
        configTargetAgentId: config.data.target_agent_id,
        workspaceSecret: env.LIGHTRAG_WORKSPACE_SECRET,
        artifact: {
          originalStorageKey: candidate.original_storage_key,
          normalizedStorageKey: candidate.normalized_storage_key,
          derivativeStorageKey: candidate.derivative_storage_key,
          mediaType: candidate.media_type,
          rawChecksum: candidate.raw_checksum,
          normalizedChecksum: candidate.normalized_checksum,
          byteSize: candidate.byte_size,
        },
        bytes: new Uint8Array(),
        mediaType: candidate.media_type,
        title: candidate.canonical_url,
        // Workspace scraping is intentionally bound to the single global
        // Gov-Agent workspace. The config target is still validated above so a
        // stale/foreign run can never be promoted.
        agentIds: [GLOBAL_AGENT_ID],
      }, {
        resolveSource: async (input) => {
          const { data, error } = await (db.rpc as any)("find_or_create_web_scrape_source", {
            actor_id: input.actorId,
            target_institution_id: input.institutionId,
            candidate_revision_id: input.candidateRevisionId,
          });
          if (error || !data) throw error ?? new Error("Web source resolution failed.");
          return { sourceId: data as string };
        },
        getObject: async (storageKey: string) => {
          const { data, error } = await db.storage.from("web-scrape-files").download(storageKey);
          if (error || !data) throw error ?? new Error("Candidate artifact unavailable.");
          return { body: new Uint8Array(await data.arrayBuffer()), contentType: data.type || candidate.media_type };
        },
        putSnapshot: async (input) => {
          const { error } = await db.storage.from("knowledge-files").upload(
            input.path,
            input.bytes,
            { contentType: input.contentType, upsert: input.upsert },
          );
          if (error) throw error;
        },
        removeSnapshot: async (input) => {
          const { error } = await db.storage.from(input.bucket).remove([input.path]);
          if (error) throw error;
        },
        prepare: async (input) => {
          const { data, error } = await (db.rpc as any)("prepare_web_scrape_promotion", {
            actor_id: input.actorId,
            target_institution_id: input.institutionId,
            candidate_revision_id: input.candidateRevisionId,
            worker_id: input.workerId,
            p_revision_id: input.revisionId,
            title_snapshot: input.title,
            content_storage_bucket: input.bucket,
            content_storage_path: input.path,
            content_checksum: input.contentChecksum,
            lease_seconds: input.leaseSeconds ?? 90,
          });
          if (error || !data?.[0]) throw error ?? new Error("Promotion preparation failed.");
          return { sourceId: data[0].source_id, revisionId: data[0].revision_id, jobId: data[0].job_id };
        },
        indexRevision: async (input) => indexRevisionForScopes({
          db,
          clientForAgent: () => new LightRagClient({
            baseUrl: env.LIGHTRAG_ADAPTER_URL,
            token: env.LIGHTRAG_SERVICE_TOKEN,
            signingSecret: env.LIGHTRAG_SIGNING_SECRET,
            timeoutMs: 120_000,
          }),
          workspaceSecret: input.workspaceSecret,
          institutionId: input.institutionId,
          sourceId: input.sourceId,
          revisionId: input.revisionId,
          jobId: input.jobId,
          workerId: input.workerId,
          mediaType: input.mediaType as Parameters<typeof indexRevisionForScopes>[0]["mediaType"],
          bytes: input.bytes,
          agentIds: input.agentIds,
          signal: input.signal,
          beforeActivate: input.beforeActivate,
        }),
        completeKeep: async (input) => {
          const { error } = await (db.rpc as any)("complete_web_scrape_keep", {
            candidate_revision_id: input.candidateRevisionId,
            actor_id: input.actorId,
            target_promoted_revision_id: input.targetPromotedRevisionId,
          });
          if (error) throw error;
        },
      }, new AbortController().signal);
      sourceIds.push(promoted.sourceId);
      revisionIds.push(promoted.revisionId);
    }
  } catch (error) {
    return managementFailure("unavailable", error instanceof Error ? error.message : "Kandidat tidak dapat dipromosikan.");
  }
  refresh(institutionSlug);
  revalidatePath(`/workspace/${institutionSlug}/knowledge`);
  return managementSuccess("Kandidat dipromosikan ke knowledgebase.", { sourceIds, revisionIds });
}
