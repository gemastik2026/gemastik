"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePlatformAdmin, requirePlatformManagementContext } from "@/lib/auth/access";
import { createPlatformManagementContext } from "@/lib/resources/management-context";
import { resolvePlatformOwnerTarget } from "@/lib/resources/owner-target";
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
  owner: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("platform") }),
      z.object({ kind: z.literal("institution"), institutionId: uuid }),
    ])
    .optional(),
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
  const management = createPlatformManagementContext(actor);
  const parsed = connectionSchema.parse(input);
  const targetScope = await resolvePlatformOwnerTarget(actor, parsed.owner ?? { kind: "platform" });
  const { owner: _owner, ...connection } = parsed;
  const result = await saveConnection({ management, targetScope }, connection);
  refresh(result.id);
  return result;
}

export async function healthCheckAction(connectionId: string) {
  const management = await requirePlatformManagementContext();
  const targetConnectionId = uuid.parse(connectionId);
  const health = await checkConnection({ management }, targetConnectionId);
  refresh(targetConnectionId);
  return health;
}

export async function discoverToolsAction(connectionId: string) {
  const management = await requirePlatformManagementContext();
  const targetConnectionId = uuid.parse(connectionId);
  const ctx = { management };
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
  const management = await requirePlatformManagementContext();
  await setToolActive({ management }, { connectionId, toolId, active });
  refresh(connectionId);
}

export async function deleteConnectionAction(connectionId: string) {
  const management = await requirePlatformManagementContext();
  await deleteConnection({ management }, { connectionId });
  refresh();
}

export async function testToolAction(input: TestToolInput) {
  const management = await requirePlatformManagementContext();
  const parsed = testInputSchema.parse(input);
  const explicitKey = parsed.input.idempotencyKey;
  const idempotencyKey =
    typeof explicitKey === "string" && uuid.safeParse(explicitKey).success
      ? explicitKey
      : randomUUID();
  return testTool({ management }, { toolId: parsed.toolId, input: parsed.input, idempotencyKey });
}
