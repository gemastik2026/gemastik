"use server";

import { revalidatePath } from "next/cache";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createFileSource, createTextSource, createUrlSource, deleteSource, reindexSource, replaceFileSource } from "@/lib/knowledge/service";
import type { AddSourceInput } from "@/components/knowledge/add-source-form";

function refresh(slug: string, sourceId?: string) {
  revalidatePath(`/workspace/${slug}/knowledge`);
  if (sourceId) revalidatePath(`/workspace/${slug}/knowledge/${sourceId}`);
}

export async function addSourceAction(institutionSlug: string, input: AddSourceInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = { actorId: actor.id, institutionId: membership.institutionId };
  if (input.kind === "file") await createFileSource({ ...context, title: input.title, file: input.file });
  else if (input.kind === "text") await createTextSource({ ...context, title: input.title, text: input.text });
  else await createUrlSource({ ...context, title: input.title, url: input.url });
  refresh(institutionSlug);
}

export async function reindexSourceAction(institutionSlug: string, sourceId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  await reindexSource({ actorId: actor.id, institutionId: membership.institutionId, sourceId });
  refresh(institutionSlug, sourceId);
}

export async function replaceFileSourceAction(institutionSlug: string, sourceId: string, file: File) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  await replaceFileSource({ actorId: actor.id, institutionId: membership.institutionId, sourceId, file });
  refresh(institutionSlug, sourceId);
}

export async function deleteSourceAction(institutionSlug: string, sourceId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  await deleteSource({ actorId: actor.id, institutionId: membership.institutionId, sourceId });
  refresh(institutionSlug, sourceId);
}
