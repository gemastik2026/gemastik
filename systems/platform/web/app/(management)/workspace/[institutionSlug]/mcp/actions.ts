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
});
const testInputSchema = z.object({
  connectionId: uuid,
  toolId: uuid,
  input: z.record(z.string(), z.unknown()),
});

function refresh(institutionSlug: string, connectionId?: string) {
  revalidatePath(`/workspace/${institutionSlug}/mcp`);
  if (connectionId) revalidatePath(`/workspace/${institutionSlug}/mcp/${connectionId}`);
}

export async function saveConnectionAction(
  institutionSlug: string,
  input: ConnectionFormInput,
): Promise<ConnectionSaveResult> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  const parsed = connectionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Nama dan endpoint wajib diisi dengan format yang benar." };
  }
  try {
    const result = await saveConnection({ management }, parsed.data);
    refresh(institutionSlug, result.id);
    return { ok: true, id: result.id };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Koneksi MCP tidak dapat disimpan.",
    };
  }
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

export async function setPublicationAction(
  institutionSlug: string,
  connectionId: string,
  published: boolean,
  expectedDiscoveryRevision: number,
  expectedPublishedRevision?: number,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const management = await requireInstitutionManagementContext(institutionSlug);
  try {
    await setPublication(
      { management },
      { connectionId, published, expectedDiscoveryRevision, expectedPublishedRevision },
    );
    refresh(institutionSlug, connectionId);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Publikasi tidak dapat diubah.",
    };
  }
}

export async function testToolAction(
  institutionSlug: string,
  input: TestToolInput,
): Promise<ToolTestOutcome> {
  const management = await requireInstitutionManagementContext(institutionSlug);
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
