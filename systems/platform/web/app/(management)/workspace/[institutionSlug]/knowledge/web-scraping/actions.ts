"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWebScrapeRepository } from "@/lib/web-scraping/repository";
import { scrapeConfigInputSchema } from "@/lib/web-scraping/schema";

function refresh(slug: string) {
  revalidatePath(`/workspace/${slug}/knowledge/web-scraping`);
}

export async function createConfigurationAction(institutionSlug: string, input: unknown) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const config = scrapeConfigInputSchema.parse(input);
  const repo = createWebScrapeRepository();
  const id = await repo.createConfig({
    actorId: actor.id,
    institutionId: membership.institutionId,
    config,
  });
  refresh(institutionSlug);
  return { id };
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

export async function scrapeSelectedDiscoveriesAction(institutionSlug: string, configId: string, revisionIds: string[]) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const repo = createWebScrapeRepository();
  await repo.enqueueRun({
    actorId: actor.id,
    institutionId: membership.institutionId,
    configId,
    trigger: "map_selection",
    selectedUrls: revisionIds,
  });
  refresh(institutionSlug);
}
