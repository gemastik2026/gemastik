"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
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
  const management = await requireInstitutionManagementContext(institutionSlug);
  const parsed = connectionSchema.parse(input);
  const result = await saveConnection({ management }, parsed);
  refresh(institutionSlug, result.id);
  return result;
}

export async function healthCheckAction(institutionSlug: string, connectionId: string) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const health = await checkConnection({ management }, targetConnectionId);
  refresh(institutionSlug, targetConnectionId);
  return health;
}

export async function discoverToolsAction(institutionSlug: string, connectionId: string) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const ctx = { management };
  const health = await checkConnection(ctx, targetConnectionId);
  if (health.status !== "healthy") {
    refresh(institutionSlug, targetConnectionId);
    return { health, discovery: null };
  }
  const discovery = await discoverConnectionTools(ctx, targetConnectionId);
  refresh(institutionSlug, targetConnectionId);
  return { health, discovery };
}

export async function setToolActiveAction(
  institutionSlug: string,
  connectionId: string,
  toolId: string,
  active: boolean,
) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  await setToolActive({ management }, { connectionId, toolId, active });
  refresh(institutionSlug, connectionId);
}

export async function deleteConnectionAction(institutionSlug: string, connectionId: string) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  await deleteConnection({ management }, { connectionId });
  refresh(institutionSlug);
}

export async function testToolAction(institutionSlug: string, input: TestToolInput) {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const parsed = testInputSchema.parse(input);
  const explicitKey = parsed.input.idempotencyKey;
  const idempotencyKey =
    typeof explicitKey === "string" && uuid.safeParse(explicitKey).success
      ? explicitKey
      : randomUUID();
  return testTool({ management }, { toolId: parsed.toolId, input: parsed.input, idempotencyKey });
}
