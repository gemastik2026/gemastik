"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createFileSource, createTextSource, deleteSource } from "@/lib/knowledge/service";
import { saveKnowledgeSourceRevision } from "@/lib/knowledge/editing";
import { getKnowledgeProcessingSnapshot, getKnowledgeSourceDetail } from "@/lib/knowledge/detail";
import { createFileBatch } from "@/lib/knowledge/batches";
import {
  getKnowledgeReviewDetail,
  saveKnowledgeDraft,
  resetKnowledgeDraft,
  rejectKnowledgeDraft,
  approveKnowledgeDraft,
  reparseKnowledgeSource,
  retryKnowledgeParse,
} from "@/lib/knowledge/review";
import type { KnowledgeProcessingSnapshot, KnowledgeSaveResult, KnowledgeSourceDetail } from "@/lib/knowledge/types";
import type { AddSourceInput } from "@/components/knowledge/add-source-form";

function refresh(slug: string, sourceId?: string) {
  revalidatePath(`/workspace/${slug}/knowledge`);
  if (sourceId) revalidatePath(`/workspace/${slug}/knowledge/${sourceId}`);
}

export async function addSourceAction(institutionSlug: string, input: AddSourceInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = { actorId: actor.id, institutionId: membership.institutionId };
  if (input.kind === "file") await createFileSource({ ...context, title: input.title, file: input.file });
  else await createTextSource({ ...context, title: input.title, text: input.text });
  refresh(institutionSlug);
}

export async function createFileBatchAction(institutionSlug: string, files: File[]) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const batch = await createFileBatch({
    actorId: actor.id,
    institutionId: membership.institutionId,
    files,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge`);
  return batch;
}

export async function saveKnowledgeSourceAction(
  institutionSlug: string,
  input: {
    sourceId: string;
    expectedEditVersion: number;
    title: string;
    markdown: string;
  },
): Promise<KnowledgeSaveResult> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await saveKnowledgeSourceRevision({
    ...input,
    actorId: actor.id,
    institutionId: membership.institutionId,
  });
  if (!("error" in result)) {
    revalidatePath(`/workspace/${institutionSlug}/knowledge`);
  }
  return result;
}

export async function getKnowledgeSourceDetailAction(
  institutionSlug: string,
  sourceId: string,
): Promise<KnowledgeSourceDetail> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  return getKnowledgeSourceDetail({
    actorId: actor.id,
    institutionId: membership.institutionId,
    sourceId,
  });
}

export async function getKnowledgeProcessingAction(
  institutionSlug: string,
  sourceId: string,
): Promise<KnowledgeProcessingSnapshot> {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  return getKnowledgeProcessingSnapshot({
    actorId: actor.id,
    institutionId: membership.institutionId,
    sourceId,
  });
}

export async function deleteSourceAction(institutionSlug: string, sourceId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  await deleteSource({ actorId: actor.id, institutionId: membership.institutionId, sourceId });
  refresh(institutionSlug, sourceId);
}

export async function getReviewDetailAction(institutionSlug: string, sourceId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  return getKnowledgeReviewDetail({
    actorId: actor.id,
    institutionId: membership.institutionId,
    sourceId,
  });
}

export async function saveDraftAction(
  institutionSlug: string,
  input: { sourceId: string; draftId: string; markdown: string; expectedVersion: number },
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await saveKnowledgeDraft({
    ...input,
    actorId: actor.id,
    institutionId: membership.institutionId,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}

export async function resetDraftAction(institutionSlug: string, input: { sourceId: string; draftId: string }) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  await resetKnowledgeDraft({ ...input, actorId: actor.id, institutionId: membership.institutionId });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
}

export async function rejectDraftAction(institutionSlug: string, input: { sourceId: string; draftId: string }) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  await rejectKnowledgeDraft({ ...input, actorId: actor.id, institutionId: membership.institutionId });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
}

export async function approveDraftAction(
  institutionSlug: string,
  input: { sourceId: string; draftId: string; expectedVersion: number; markdown: string },
) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await approveKnowledgeDraft({
    ...input,
    actorId: actor.id,
    institutionId: membership.institutionId,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}

export async function reparseSourceAction(institutionSlug: string, input: { sourceId: string; contentChecksum: string }) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await reparseKnowledgeSource({
    ...input,
    actorId: actor.id,
    institutionId: membership.institutionId,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}

export async function retryParseAction(institutionSlug: string, input: { sourceId: string }) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const result = await retryKnowledgeParse({ ...input, actorId: actor.id, institutionId: membership.institutionId });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}
