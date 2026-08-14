import "server-only";

import { z } from "zod";
import { assertExecutionAuthorized } from "./gatekeeper";
import type { GateState } from "./contracts";
import type { LiveGovAgent } from "./live-agent";
import type { DispatchMutationFn } from "./mutation-dispatch";
import { resolveSkillForOperation } from "./operation-skill-resolver";

/** Sanitizes an operation runtime name into the SDK tool charset [a-zA-Z0-9_-]. */
export function submitToolName(operation: string): string {
  const sanitized = operation.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `submit_${sanitized}`;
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

function transportSchemaFor(property: JsonSchema): z.ZodTypeAny {
  switch (property.type) {
    case "integer":
    case "number":
      return z.number();
    case "boolean":
      return z.boolean();
    case "array":
      return z.array(z.unknown());
    case "object":
      return z.record(z.string(), z.unknown());
    default:
      return z.string();
  }
}

function platformManagedFieldKeys(
  live: LiveGovAgent,
  mutationTool: LiveGovAgent["tools"][number],
): Set<string> {
  const policies = mutationTool.documentPolicies.length > 0
    ? mutationTool.documentPolicies
    : live.documentPolicies.filter((policy) => policy.operation === mutationTool.runtimeName);
  return new Set(policies.flatMap((policy) => policy.documentFields.map((field) => field.fieldKey)));
}

function isDocumentArraySchema(property: JsonSchema): boolean {
  if (property.type !== "array" || !property.items || property.items.type !== "object") {
    return false;
  }
  const itemProperties = property.items.properties ?? {};
  return ["field_key", "filename", "mime_type", "size_bytes"].every(
    (key) => key in itemProperties,
  );
}

function platformManagedInputKeys(
  live: LiveGovAgent,
  mutationTool: LiveGovAgent["tools"][number],
): Set<string> {
  const managed = platformManagedFieldKeys(live, mutationTool);
  const properties = ((mutationTool.inputSchema as JsonSchema).properties ?? {});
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
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const inputSchema = mutationTool.inputSchema as JsonSchema;
  const skill = resolveSkillForOperation(live, mutationTool.runtimeName);
  if (!skill) throw new Error("MUTATION_SKILL_NOT_FOUND");
  const properties = inputSchema.properties ?? {};
  const managedFieldKeys = platformManagedInputKeys(live, mutationTool);
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, property] of Object.entries(properties)) {
    if (
      key === "idempotency_key"
      || key === "idempotencyKey"
      || managedFieldKeys.has(key)
    ) continue;
    // Keep only primitive transport typing here. The MCP server owns
    // requiredness, enum, format, bounds, and all other business validation.
    shape[key] = transportSchemaFor(property).optional();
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
  parameters: z.ZodObject<Record<string, z.ZodTypeAny>>;
  needsApproval: boolean;
  execute: (args: Record<string, unknown>, context?: unknown) => Promise<string>;
};

/**
 * Emits one submit_<operation> function tool per available mutation tool.
 * needsApproval is unconditionally true; execute re-validates the GateState
 * server-side (defense in depth) before dispatching the MCP mutation.
 */
export function buildSubmitTools(
  live: LiveGovAgent,
  deps: SubmitToolDeps,
): SubmitTool[] {
  const seenOperations = new Set<string>();
  return live.tools
    .filter((candidate) => {
      if (!candidate.available || !candidate.mutation || seenOperations.has(candidate.runtimeName)) {
        return false;
      }
      seenOperations.add(candidate.runtimeName);
      return true;
    })
    .flatMap((mutationTool) => {
      if (!resolveSkillForOperation(live, mutationTool.runtimeName)) return [];
      const parameters = compileSubmitParameters(live, mutationTool);
      const operation = mutationTool.runtimeName;
      return [{
        name: submitToolName(operation),
        description:
          mutationTool.description ||
          `Kirim pengajuan ${operation} ke sistem instansi. Hanya panggil setelah semua field wajib terkumpul.`,
        parameters,
        needsApproval: true,
        execute: async (args) => {
          const typedArgs = args as Record<string, unknown>;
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
      }];
    });
}
