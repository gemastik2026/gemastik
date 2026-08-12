"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext, createPlatformKnowledgeContextForTarget, loadKnowledgeSpaceForResource, type KnowledgeAuthorizationContext, type KnowledgeSpace } from "@/lib/knowledge/context";
import { createFileBatch } from "@/lib/knowledge/batches";
import { createFileSource, createTextSource } from "@/lib/knowledge/service";
import {
  approveKnowledgeDraft,
  rejectKnowledgeDraft,
  reparseKnowledgeSource,
  resetKnowledgeDraft,
  retryKnowledgeParse,
  saveKnowledgeDraft,
} from "@/lib/knowledge/review";
import { resourceRevalidationPaths } from "@/lib/resources/cache";
import type { ResourceScope } from "@/lib/resources/scope";
import type { AddSourceInput } from "@/components/knowledge/add-source-form";
import { resolvePlatformOwnerTarget } from "@/lib/resources/owner-target";

async function context(owner?: AddSourceInput["owner"]) {
  const actor = await requirePlatformAdmin();
  if (!owner || owner.kind === "platform") {
    return createPlatformKnowledgeContext(actor);
  }
  const target = await resolvePlatformOwnerTarget(actor, owner ?? { kind: "platform" });
  return createPlatformKnowledgeContextForTarget(actor, target);
}

function spaceScope(space: KnowledgeSpace): ResourceScope {
  if (space.ownerScope === "platform") return { kind: "platform" };
  return {
    kind: "institution",
    institutionId: space.institutionId!,
    institutionSlug: space.institutionSlug!,
  };
}

/** Revalidates the Platform Knowledge collection/detail and, for a source the
 * Platform admin mutated on behalf of an institution, the actual owner's
 * workspace collection/detail. */
async function refresh(trusted: KnowledgeAuthorizationContext, sourceId?: string) {
  let scope: ResourceScope = trusted.management.kind === "platform_admin"
    ? trusted.contextInstitutionId && trusted.contextInstitutionSlug
      ? { kind: "institution", institutionId: trusted.contextInstitutionId, institutionSlug: trusted.contextInstitutionSlug }
      : { kind: "platform" }
    : trusted.management.scope;
  if (sourceId) {
    try {
      scope = spaceScope(await loadKnowledgeSpaceForResource({ context: trusted, sourceId }));
    } catch {
      scope = trusted.management.kind === "platform_admin" ? { kind: "platform" } : trusted.management.scope;
    }
  }
  for (const path of resourceRevalidationPaths({ domain: "knowledge", scope, resourceId: sourceId })) {
    revalidatePath(path);
  }
}

export async function addSourceAction(input: AddSourceInput) {
  const trusted = await context(input.owner);
  const { owner: _owner, ...source } = input;
  if (source.kind === "file") {
    if (source.files.length === 1) {
      await createFileSource({ context: trusted, title: source.title, file: source.files[0]! });
    } else {
      const batch = await createFileBatch({ context: trusted, files: source.files });
      await refresh(trusted);
      return batch;
    }
  } else {
    await createTextSource({ context: trusted, title: source.title, text: source.text });
  }
  await refresh(trusted);
}

export async function saveDraftAction(input: { sourceId: string; draftId: string; markdown: string; expectedVersion: number }) {
  const trusted = await context();
  const result = await saveKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
  return result;
}

export async function resetDraftAction(input: { sourceId: string; draftId: string }) {
  const trusted = await context();
  await resetKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
}

export async function rejectDraftAction(input: { sourceId: string; draftId: string }) {
  const trusted = await context();
  await rejectKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
}

export async function approveDraftAction(input: { sourceId: string; draftId: string; expectedVersion: number; markdown: string }) {
  const trusted = await context();
  const result = await approveKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
  return result;
}

export async function reparseSourceAction(input: { sourceId: string; contentChecksum: string }) {
  const trusted = await context();
  const result = await reparseKnowledgeSource({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
  return result;
}

export async function retryParseAction(input: { sourceId: string }) {
  const trusted = await context();
  const result = await retryKnowledgeParse({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
  return result;
}
