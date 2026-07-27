"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { platformScope } from "@/lib/resources/scope";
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

function refresh(connectionId?: string) {
  revalidatePath("/platform/mcp");
  if (connectionId) revalidatePath(`/platform/mcp/${connectionId}`);
}

export async function saveConnectionAction(input: ConnectionFormInput) {
  const actor = await requirePlatformAdmin();
  const parsed = connectionSchema.parse(input);
  const scope = platformScope();
  const result = await saveConnection({ actorId: actor.id, scope }, parsed);
  refresh(result.id);
  return result;
}

export async function healthCheckAction(connectionId: string) {
  const actor = await requirePlatformAdmin();
  const targetConnectionId = uuid.parse(connectionId);
  const scope = platformScope();
  const health = await checkConnection({ actorId: actor.id, scope }, targetConnectionId);
  refresh(targetConnectionId);
  return health;
}

export async function discoverToolsAction(connectionId: string) {
  const actor = await requirePlatformAdmin();
  const targetConnectionId = uuid.parse(connectionId);
  const scope = platformScope();
  const ctx = { actorId: actor.id, scope };
  const health = await checkConnection(ctx, targetConnectionId);
  if (health.status !== "healthy") {
    refresh(targetConnectionId);
    return { health, discovery: null };
  }
  const discovery = await discoverConnectionTools(ctx, targetConnectionId);
  refresh(targetConnectionId);
  return { health, discovery };
}

export async function setToolActiveAction(connectionId: string, toolId: string, active: boolean) {
  const actor = await requirePlatformAdmin();
  const scope = platformScope();
  await setToolActive({ actorId: actor.id, scope }, { connectionId, toolId, active });
  refresh(connectionId);
}

export async function deleteConnectionAction(connectionId: string) {
  const actor = await requirePlatformAdmin();
  const scope = platformScope();
  await deleteConnection({ actorId: actor.id, scope }, { connectionId });
  refresh();
}

export async function testToolAction(input: TestToolInput) {
  const actor = await requirePlatformAdmin();
  const parsed = testInputSchema.parse(input);
  const scope = platformScope();
  const explicitKey = parsed.input.idempotencyKey;
  const idempotencyKey = typeof explicitKey === "string" && uuid.safeParse(explicitKey).success
    ? explicitKey
    : randomUUID();
  return testTool({ actorId: actor.id, scope }, { toolId: parsed.toolId, input: parsed.input, idempotencyKey });
}
