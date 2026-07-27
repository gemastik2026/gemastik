"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { institutionScope } from "@/lib/resources/scope";
import {
  saveConnection,
  checkConnection,
  discoverConnectionTools,
  setToolActive,
  deleteConnection,
  testTool,
} from "@/lib/mcp/action-service";
import type { ConnectionFormInput } from "@/components/mcp/connection-form";
import type { TestToolInput } from "@/components/mcp/test-tool-dialog";

const uuid = z.uuid();
const connectionSchema = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(120),
  endpoint: z.url(),
  authType: z.enum(["none", "bearer_token"]),
  bearerToken: z.string().trim().min(1).max(8192).optional(),
  referenceAdapter: z.boolean(),
});
const testInputSchema = z.object({
  toolId: uuid,
  input: z.record(z.string(), z.unknown()),
});

function refresh(institutionSlug: string, connectionId?: string) {
  revalidatePath(`/workspace/${institutionSlug}/mcp`);
  if (connectionId) revalidatePath(`/workspace/${institutionSlug}/mcp/${connectionId}`);
}

export async function saveConnectionAction(institutionSlug: string, input: ConnectionFormInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = connectionSchema.parse(input);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const result = await saveConnection({ actorId: actor.id, scope }, parsed);
  refresh(institutionSlug, result.id);
  return result;
}

export async function healthCheckAction(institutionSlug: string, connectionId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const health = await checkConnection({ actorId: actor.id, scope }, targetConnectionId);
  refresh(institutionSlug, targetConnectionId);
  return health;
}

export async function discoverToolsAction(institutionSlug: string, connectionId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const ctx = { actorId: actor.id, scope };
  const health = await checkConnection(ctx, targetConnectionId);
  if (health.status !== "healthy") {
    refresh(institutionSlug, targetConnectionId);
    return { health, discovery: null };
  }
  const discovery = await discoverConnectionTools(ctx, targetConnectionId);
  refresh(institutionSlug, targetConnectionId);
  return { health, discovery };
}

export async function setToolActiveAction(institutionSlug: string, connectionId: string, toolId: string, active: boolean) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  await setToolActive({ actorId: actor.id, scope }, { connectionId, toolId, active });
  refresh(institutionSlug, connectionId);
}

export async function deleteConnectionAction(institutionSlug: string, connectionId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  await deleteConnection({ actorId: actor.id, scope }, { connectionId });
  refresh(institutionSlug);
}

export async function testToolAction(institutionSlug: string, input: TestToolInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = testInputSchema.parse(input);
  const scope = institutionScope({ institutionId: membership.institutionId, institutionSlug });
  const explicitKey = parsed.input.idempotencyKey;
  const idempotencyKey = typeof explicitKey === "string" && uuid.safeParse(explicitKey).success
    ? explicitKey
    : randomUUID();
  return testTool({ actorId: actor.id, scope }, { toolId: parsed.toolId, input: parsed.input, idempotencyKey });
}
