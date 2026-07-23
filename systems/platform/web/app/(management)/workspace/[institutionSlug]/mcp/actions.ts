"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import {
  checkConnection,
  discoverConnectionTools,
  saveConnection,
  saveToolMappings,
  testTool,
} from "@/lib/mcp/service";
import type { ConnectionFormInput } from "@/components/mcp/connection-form";
import type { TestToolInput } from "@/components/mcp/test-tool-dialog";
import type { ToolMappingInput } from "@/components/mcp/tool-mapping-form";

const uuid = z.uuid();
const connectionSchema = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1).max(120),
  endpoint: z.url(),
  authType: z.enum(["none", "bearer_token"]),
  bearerToken: z.string().trim().min(1).max(8192).optional(),
  referenceAdapter: z.boolean(),
});
const mappingSchema = z.object({
  skillId: uuid,
  toolId: uuid,
  isRequired: z.boolean(),
  isMutation: z.boolean(),
  requiresConfirmation: z.boolean(),
}).superRefine((mapping, context) => {
  if (mapping.isMutation && !mapping.requiresConfirmation) {
    context.addIssue({ code: "custom", message: "Tool mutasi wajib memerlukan konfirmasi." });
  }
});
const testInputSchema = z.object({
  skillId: uuid,
  toolId: uuid,
  input: z.record(z.string(), z.unknown()),
  confirmed: z.boolean(),
});

function refresh(institutionSlug: string, connectionId?: string) {
  revalidatePath(`/workspace/${institutionSlug}/mcp`);
  if (connectionId) revalidatePath(`/workspace/${institutionSlug}/mcp/${connectionId}`);
}

export async function saveConnectionAction(institutionSlug: string, input: ConnectionFormInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = connectionSchema.parse(input);
  const result = await saveConnection({
    actorId: actor.id,
    institutionId: membership.institutionId,
    ...parsed,
  });
  refresh(institutionSlug, result.id);
  return result;
}

export async function healthCheckAction(institutionSlug: string, connectionId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const health = await checkConnection({
    actorId: actor.id,
    institutionId: membership.institutionId,
    connectionId: targetConnectionId,
  });
  refresh(institutionSlug, targetConnectionId);
  return health;
}

export async function discoverToolsAction(institutionSlug: string, connectionId: string) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const context = { actorId: actor.id, institutionId: membership.institutionId, connectionId: targetConnectionId };
  const health = await checkConnection(context);
  if (health.status !== "healthy") {
    refresh(institutionSlug, targetConnectionId);
    return { health, discovery: null };
  }
  const discovery = await discoverConnectionTools(context);
  refresh(institutionSlug, targetConnectionId);
  return { health, discovery };
}

export async function saveToolMappingsAction(institutionSlug: string, connectionId: string, mappings: ToolMappingInput[]) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const targetConnectionId = uuid.parse(connectionId);
  const parsedMappings = z.array(mappingSchema).max(1000).parse(mappings);
  await saveToolMappings({
    actorId: actor.id,
    institutionId: membership.institutionId,
    connectionId: targetConnectionId,
    mappings: parsedMappings,
  });
  refresh(institutionSlug, targetConnectionId);
}

export async function testToolAction(institutionSlug: string, input: TestToolInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const parsed = testInputSchema.parse(input);
  const explicitKey = parsed.input.idempotencyKey;
  const idempotencyKey = typeof explicitKey === "string" && uuid.safeParse(explicitKey).success
    ? explicitKey
    : randomUUID();
  return testTool({
    actorId: actor.id,
    institutionId: membership.institutionId,
    ...parsed,
    idempotencyKey,
  });
}
