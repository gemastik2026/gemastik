"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/auth/access";
import {
  createPlatformKnowledgeContext,
  createPlatformKnowledgeContextForTarget,
  loadKnowledgeSpaceForResource,
  type KnowledgeAuthorizationContext,
  type KnowledgeSpace,
} from "@/lib/knowledge/context";
import { uploadKnowledgeSource } from "@/lib/knowledge/upload-client";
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
  const target = await resolvePlatformOwnerTarget(actor, owner);
  return createPlatformKnowledgeContextForTarget(actor, target);
}

function spaceScope(space: KnowledgeSpace): ResourceScope {
  if (space.ownerScope === "platform") return { kind: "platform" };
  if (!space.institutionId || !space.institutionSlug) {
    throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
  }
  return {
    kind: "institution",
    institutionId: space.institutionId,
    institutionSlug: space.institutionSlug,
  };
}

/** Revalidates the Platform Knowledge collection/detail and, for a source the
 * Platform admin mutated on behalf of an institution, the actual owner's
 * workspace collection/detail. */
async function refresh(trusted: KnowledgeAuthorizationContext, sourceId?: string) {
  let scope: ResourceScope =
    trusted.management.kind === "platform_admin"
      ? trusted.contextInstitutionId && trusted.contextInstitutionSlug
        ? {
            kind: "institution",
            institutionId: trusted.contextInstitutionId,
            institutionSlug: trusted.contextInstitutionSlug,
          }
        : { kind: "platform" }
      : trusted.management.scope;
  if (sourceId) {
    try {
      scope = spaceScope(await loadKnowledgeSpaceForResource({ context: trusted, sourceId }));
    } catch {
      scope =
        trusted.management.kind === "platform_admin"
          ? { kind: "platform" }
          : trusted.management.scope;
    }
  }
  for (const path of resourceRevalidationPaths({
    domain: "knowledge",
    scope,
    resourceId: sourceId,
  })) {
    revalidatePath(path);
  }
}

export async function addSourceAction(input: AddSourceInput) {
  const trusted = await context(input.owner);
  const { owner: _owner, ...source } = input;
  const result =
    source.kind === "file"
      ? await uploadKnowledgeSource({ context: trusted, title: source.title, files: source.files })
      : await uploadKnowledgeSource({ context: trusted, title: source.title, text: source.text });
  await refresh(trusted);
  return result;
}

export async function saveDraftAction(input: {
  sourceId: string;
  draftId: string;
  markdown: string;
  expectedVersion: number;
}) {
  const trusted = await context();
  const result = await saveKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
  return result;
}

export async function resetDraftAction(input: { sourceId: string; draftId: string }) {
  const trusted = await context();
  const result = await resetKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
  return result;
}

export async function rejectDraftAction(input: { sourceId: string; draftId: string }) {
  const trusted = await context();
  await rejectKnowledgeDraft({ ...input, context: trusted });
  await refresh(trusted, input.sourceId);
}

export async function approveDraftAction(input: {
  sourceId: string;
  draftId: string;
  expectedVersion: number;
  markdown: string;
}) {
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

export async function saveReviewDraftAction(
  sourceId: string,
  input: { draftId: string; markdown: string; expectedVersion: number },
) {
  return saveDraftAction({ sourceId, ...input });
}

export async function resetReviewDraftAction(sourceId: string, input: { draftId: string }) {
  return resetDraftAction({ sourceId, ...input });
}

export async function rejectReviewDraftAction(sourceId: string, input: { draftId: string }) {
  return rejectDraftAction({ sourceId, ...input });
}

export async function approveReviewDraftAction(
  sourceId: string,
  input: { draftId: string; expectedVersion: number; markdown: string },
) {
  return approveDraftAction({ sourceId, ...input });
}

export async function reparseReviewSourceAction(sourceId: string, contentChecksum: string | null) {
  if (!contentChecksum) throw new Error("Checksum konten tidak tersedia.");
  await reparseSourceAction({ sourceId, contentChecksum });
}
