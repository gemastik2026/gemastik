"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { createFileSource, createTextSource } from "@/lib/knowledge/service";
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
import type { AddSourceInput } from "@/components/knowledge/add-source-form";

function refresh(slug: string, sourceId?: string) {
  revalidatePath(`/workspace/${slug}/knowledge`);
  if (sourceId) revalidatePath(`/workspace/${slug}/knowledge/${sourceId}`);
}

export async function addSourceAction(institutionSlug: string, input: AddSourceInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext({ actor, membership }, institutionSlug);
  if (input.kind === "file") await createFileSource({ context, title: input.title, file: input.file });
  else await createTextSource({ context, title: input.title, text: input.text });
  refresh(institutionSlug);
}

export async function createFileBatchAction(institutionSlug: string, files: File[]) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext({ actor, membership }, institutionSlug);
  const batch = await createFileBatch({
    context,
    files,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge`);
  return batch;
}

export async function getReviewDetailAction(institutionSlug: string, sourceId: string) {
  const authorized = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext(authorized, institutionSlug);
  return getKnowledgeReviewDetail({
    context,
    sourceId,
  });
}

export async function saveDraftAction(
  institutionSlug: string,
  input: { sourceId: string; draftId: string; markdown: string; expectedVersion: number },
) {
  const authorized = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext(authorized, institutionSlug);
  const result = await saveKnowledgeDraft({
    ...input,
    context,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}

export async function resetDraftAction(institutionSlug: string, input: { sourceId: string; draftId: string }) {
  const context = createWorkspaceKnowledgeContext(await requireInstitutionAdmin(institutionSlug), institutionSlug);
  await resetKnowledgeDraft({ ...input, context });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
}

export async function rejectDraftAction(institutionSlug: string, input: { sourceId: string; draftId: string }) {
  const context = createWorkspaceKnowledgeContext(await requireInstitutionAdmin(institutionSlug), institutionSlug);
  await rejectKnowledgeDraft({ ...input, context });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
}

export async function approveDraftAction(
  institutionSlug: string,
  input: { sourceId: string; draftId: string; expectedVersion: number; markdown: string },
) {
  const context = createWorkspaceKnowledgeContext(await requireInstitutionAdmin(institutionSlug), institutionSlug);
  const result = await approveKnowledgeDraft({
    ...input,
    context,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}

export async function reparseSourceAction(institutionSlug: string, input: { sourceId: string; contentChecksum: string }) {
  const context = createWorkspaceKnowledgeContext(await requireInstitutionAdmin(institutionSlug), institutionSlug);
  const result = await reparseKnowledgeSource({
    ...input,
    context,
  });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}

export async function retryParseAction(institutionSlug: string, input: { sourceId: string }) {
  const context = createWorkspaceKnowledgeContext(await requireInstitutionAdmin(institutionSlug), institutionSlug);
  const result = await retryKnowledgeParse({ ...input, context });
  revalidatePath(`/workspace/${institutionSlug}/knowledge/${input.sourceId}`);
  return result;
}
