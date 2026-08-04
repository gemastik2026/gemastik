"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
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
import type { AddSourceInput } from "@/components/knowledge/add-source-form";

async function context() {
  return createPlatformKnowledgeContext(await requirePlatformAdmin());
}

function refresh(sourceId?: string) {
  revalidatePath("/platform/knowledge");
  if (sourceId) revalidatePath(`/platform/knowledge/${sourceId}`);
}

export async function addSourceAction(input: AddSourceInput) {
  const trusted = await context();
  if (input.kind === "file") await createFileSource({ context: trusted, title: input.title, file: input.file });
  else await createTextSource({ context: trusted, title: input.title, text: input.text });
  refresh();
}

export async function createFileBatchAction(files: File[]) {
  const batch = await createFileBatch({ context: await context(), files });
  refresh();
  return batch;
}

export async function saveDraftAction(input: { sourceId: string; draftId: string; markdown: string; expectedVersion: number }) {
  const result = await saveKnowledgeDraft({ ...input, context: await context() });
  refresh(input.sourceId);
  return result;
}

export async function resetDraftAction(input: { sourceId: string; draftId: string }) {
  await resetKnowledgeDraft({ ...input, context: await context() });
  refresh(input.sourceId);
}

export async function rejectDraftAction(input: { sourceId: string; draftId: string }) {
  await rejectKnowledgeDraft({ ...input, context: await context() });
  refresh(input.sourceId);
}

export async function approveDraftAction(input: { sourceId: string; draftId: string; expectedVersion: number; markdown: string }) {
  const result = await approveKnowledgeDraft({ ...input, context: await context() });
  refresh(input.sourceId);
  return result;
}

export async function reparseSourceAction(input: { sourceId: string; contentChecksum: string }) {
  const result = await reparseKnowledgeSource({ ...input, context: await context() });
  refresh(input.sourceId);
  return result;
}

export async function retryParseAction(input: { sourceId: string }) {
  const result = await retryKnowledgeParse({ ...input, context: await context() });
  refresh(input.sourceId);
  return result;
}
