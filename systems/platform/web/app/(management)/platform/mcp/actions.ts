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
  setPublication,
  deleteConnection,
  testTool,
} from "@/lib/mcp/action-service";
import type { ConnectionFormInput, ConnectionSaveResult } from "@/components/mcp/connection-form";
import type { TestToolInput, ToolTestOutcome } from "@/components/mcp/test-tool-dialog";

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
  connectionId: uuid,
  toolId: uuid,
  input: z.record(z.string(), z.unknown()),
});

function refresh(connectionId?: string) {
  revalidatePath("/platform/mcp");
  if (connectionId) revalidatePath(`/platform/mcp/${connectionId}`);
}

export async function saveConnectionAction(
  input: ConnectionFormInput,
): Promise<ConnectionSaveResult> {
  const actor = await requirePlatformAdmin();
  const management = createPlatformManagementContext(actor);
  const parsed = connectionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Nama dan endpoint wajib diisi dengan format yang benar." };
  }
  try {
    const targetScope = await resolvePlatformOwnerTarget(
      actor,
      parsed.data.owner ?? { kind: "platform" },
    );
    const { owner: _owner, ...connection } = parsed.data;
    const result = await saveConnection({ management, targetScope }, connection);
    refresh(result.id);
    return { ok: true, id: result.id };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Koneksi MCP tidak dapat disimpan.",
    };
  }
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

export async function setPublicationAction(
  connectionId: string,
  published: boolean,
  expectedDiscoveryRevision: number,
  expectedPublishedRevision?: number,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const management = await requirePlatformManagementContext();
  try {
    await setPublication(
      { management },
      { connectionId, published, expectedDiscoveryRevision, expectedPublishedRevision },
    );
    refresh(connectionId);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Publikasi tidak dapat diubah.",
    };
  }
}

export async function deleteConnectionAction(connectionId: string) {
  const management = await requirePlatformManagementContext();
  await deleteConnection({ management }, { connectionId });
  refresh();
}

export async function testToolAction(input: TestToolInput): Promise<ToolTestOutcome> {
  const management = await requirePlatformManagementContext();
  const parsed = testInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Input pengujian tool tidak valid." };
  }
  const explicitKey = parsed.data.input["idempotencyKey"];
  const idempotencyKey =
    typeof explicitKey === "string" && uuid.safeParse(explicitKey).success
      ? explicitKey
      : randomUUID();
  try {
    const call = await testTool(
      { management },
      {
        connectionId: parsed.data.connectionId,
        toolId: parsed.data.toolId,
        input: parsed.data.input,
        idempotencyKey,
      },
    );
    return { ok: true, call };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Pengujian tool gagal.",
    };
  }
}
