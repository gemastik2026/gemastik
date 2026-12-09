import "server-only";

import { z } from "zod";
import { assertExecutionAuthorized } from "./gatekeeper";
import type { GateState } from "./contracts";
import type { LiveGovAgent } from "./live-agent";
import type { DispatchMutationFn } from "./mutation-dispatch";
import { resolveSkillForOperation } from "./operation-skill-resolver";

/**
 * Sanitizes the operation segment into the SDK tool charset
 * [a-zA-Z0-9_-]. The public wrapper intentionally uses the same normalized
 * identity that MCP exposes for the operation; the wrapper still owns the
 * approval gate and never exposes the raw mutation server directly.
 */
export function submitToolName(operation: string): string {
  const operationName = operation.slice(operation.lastIndexOf("/") + 1);
  const sanitized = operationName.replace(/[^a-zA-Z0-9_-]/g, "_");
  return sanitized;
}

type JsonSchema = {
  type?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: unknown[];
  format?: string;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
};

function fieldTransportSchema(field: LiveGovAgent["skills"][number]["fields"][number]): z.ZodType {
  if (field.fieldType === "number") return z.number();
  if (field.fieldType === "boolean") return z.boolean();
  return z.string();
}

function nullableOptional(schema: z.ZodType): z.ZodType {
  return schema.nullable().optional();
}

function transportSchemaFor(
  property: JsonSchema,
  payloadSkill?: LiveGovAgent["skills"][number],
): z.ZodType {
  switch (property.type) {
    case "integer":
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "array":
      return z.array(z.unknown());
    case "object": {
      const staticProperties = property.properties ?? {};
      const shape: Record<string, z.ZodType> = {};
      if (Object.keys(staticProperties).length > 0) {
        for (const [key, nestedProperty] of Object.entries(staticProperties)) {
          shape[key] = nullableOptional(transportSchemaFor(nestedProperty));
        }
      } else if (payloadSkill) {
        for (const field of payloadSkill.fields) {
          shape[field.fieldKey] = nullableOptional(fieldTransportSchema(field));
        }
      }
      return z.object(shape);
    }
    default:
      return z.string();
  }
}

function platformManagedFieldKeys(
  live: LiveGovAgent,
  mutationTool: LiveGovAgent["tools"][number],
): Set<string> {
  const policies =
    mutationTool.documentPolicies.length > 0
      ? mutationTool.documentPolicies
      : live.documentPolicies.filter((policy) => policy.operation === mutationTool.runtimeName);
  return new Set(
    policies.flatMap((policy) => policy.documentFields.map((field) => field.fieldKey)),
  );
}

function isDocumentArraySchema(property: JsonSchema): boolean {
  if (property.type !== "array" || !property.items || property.items.type !== "object") {
    return false;
  }
  const itemProperties = property.items.properties ?? {};
  return ["field_key", "filename", "mime_type", "size_bytes"].every((key) => key in itemProperties);
}

function platformManagedInputKeys(
  live: LiveGovAgent,
  mutationTool: LiveGovAgent["tools"][number],
): Set<string> {
  const managed = platformManagedFieldKeys(live, mutationTool);
  const properties = (mutationTool.inputSchema as JsonSchema).properties ?? {};
  for (const [key, property] of Object.entries(properties)) {
    if (isDocumentArraySchema(property)) managed.add(key);
  }
  return managed;
}

/**
 * Compiles the operation's JSON input schema into a transport-only zod object
 * schema. Business validation belongs to the MCP server that owns the tool.
 */
export function compileSubmitParameters(
  live: LiveGovAgent,
  mutationTool: LiveGovAgent["tools"][number],
): z.ZodObject<Record<string, z.ZodType>> {
  const inputSchema = mutationTool.inputSchema as JsonSchema;
  const skill = resolveSkillForOperation(live, mutationTool.runtimeName);
  if (!skill) throw new Error("MUTATION_SKILL_NOT_FOUND");
  const properties = inputSchema.properties ?? {};
  const managedFieldKeys = platformManagedInputKeys(live, mutationTool);
  const shape: Record<string, z.ZodType> = {};

  for (const [key, property] of Object.entries(properties)) {
    if (key === "idempotency_key" || key === "idempotencyKey" || managedFieldKeys.has(key))
      continue;
    // Keep only primitive transport typing here. The MCP server owns
    // requiredness, enum, format, bounds, and all other business validation.
    // OpenAI strict tool schemas require every object property to be required;
    // nullable keeps the transport permissive without imposing MCP business
    // requiredness on the model-facing wrapper.
    shape[key] = nullableOptional(
      transportSchemaFor(property, key === "payload" ? skill : undefined),
    );
  }
  return z.object(shape);
}

export type SubmitToolDeps = {
  conversationId: string;
  /** Mutable ref to the current GateState; the turn runner advances it. */
  gate: { current: GateState };
  dispatch: DispatchMutationFn;
};

export type SubmitTool = {
  name: string;
  description: string;
  parameters: z.ZodObject<Record<string, z.ZodType>>;
  needsApproval: boolean;
  execute: (args: Record<string, unknown>, context?: unknown) => Promise<string>;
};

/**
 * Emits one model-facing function tool per available mutation operation.
 * needsApproval is unconditionally true; execute re-validates the GateState
 * server-side (defense in depth) before dispatching the MCP mutation.
 */
export function buildSubmitTools(live: LiveGovAgent, deps: SubmitToolDeps): SubmitTool[] {
  const seenOperations = new Set<string>();
  return live.tools
    .filter((candidate) => {
      if (
        !candidate.available ||
        !candidate.mutation ||
        seenOperations.has(candidate.runtimeName)
      ) {
        return false;
      }
      seenOperations.add(candidate.runtimeName);
      return true;
    })
    .flatMap((mutationTool) => {
      if (!resolveSkillForOperation(live, mutationTool.runtimeName)) return [];
      const parameters = compileSubmitParameters(live, mutationTool);
      const operation = mutationTool.runtimeName;
      return [
        {
          name: submitToolName(operation),
          description: [
            mutationTool.description ||
              `Siapkan pengajuan ${operation} untuk dikirim ke sistem instansi.`,
            "Ini adalah tool workflow untuk membuka gerbang persetujuan platform, bukan instruksi untuk menulis ringkasan secara manual.",
            "Panggil segera setelah validator bound menyatakan draf valid dan prepare_mcp_attachments berhasil.",
            "Jangan menulis ringkasan pengajuan atau pertanyaan persetujuan di prosa; pemanggilan tool ini yang membuat platform menampilkan ringkasan dan meminta persetujuan warga.",
          ].join(" "),
          parameters,
          needsApproval: true,
          execute: async (args) => {
            const typedArgs = args;
            assertExecutionAuthorized(deps.gate.current, operation, typedArgs);
            const result = await deps.dispatch({
              conversationId: deps.conversationId,
              live,
              operation,
              arguments: typedArgs,
              confirmationId: deps.gate.current.confirmationId ?? crypto.randomUUID(),
              reviewVersion: deps.gate.current.reviewVersion,
            });
            return result.message;
          },
        },
      ];
    });
}
