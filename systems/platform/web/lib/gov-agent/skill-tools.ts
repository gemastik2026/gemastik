import "server-only";

import { z } from "zod";
import {
  assertExecutionAuthorized,
  normalizeFieldValues,
  normalizeSelectValue,
  selectValueVariants,
} from "./gatekeeper";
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
  required?: string[];
};

function stringSchemaFor(property: JsonSchema, fieldRules?: {
  minLength?: number; maxLength?: number; pattern?: string; options?: string[];
}, fieldKey?: string): z.ZodTypeAny {
  if (property.enum && property.enum.length > 0 && property.enum.every((value) => typeof value === "string")) {
    const canonicalOptions = fieldRules?.options ?? property.enum as string[];
    const acceptedOptions = selectValueVariants(fieldKey ?? "", canonicalOptions);
    return z.enum(acceptedOptions as [string, ...string[]]);
  }
  let schema = z.string();
  const min = fieldRules?.minLength ?? property.minLength;
  const max = fieldRules?.maxLength ?? property.maxLength;
  const pattern = fieldRules?.pattern ?? property.pattern;
  const options = fieldRules?.options;
  if (min !== undefined) schema = schema.min(min);
  if (max !== undefined) schema = schema.max(max);
  if (pattern) schema = schema.regex(new RegExp(pattern));
  if (property.format === "email") {
    schema = schema.refine((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), {
      message: "harus berupa alamat email lengkap",
    });
  }
  if (options && options.length > 0) {
    schema = schema.refine((value) => options.includes(normalizeSelectValue(fieldKey ?? "", value, options)), {
      message: `harus salah satu dari: ${options.join(", ")}`,
    }) as unknown as z.ZodString;
  }
  return schema;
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

/**
 * Compiles the operation's JSON input schema into a zod object schema,
 * tightened by the matching skill's field validation rules.
 */
export function compileSubmitParameters(
  live: LiveGovAgent,
  mutationTool: LiveGovAgent["tools"][number],
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const inputSchema = mutationTool.inputSchema as JsonSchema;
  const skill = resolveSkillForOperation(live, mutationTool.runtimeName);
  if (!skill) throw new Error("MUTATION_SKILL_NOT_FOUND");
  const properties = inputSchema.properties ?? {};
  const required = new Set(inputSchema.required ?? []);
  const managedFieldKeys = platformManagedFieldKeys(live, mutationTool);
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, property] of Object.entries(properties)) {
    if (
      key === "idempotency_key"
      || key === "idempotencyKey"
      || managedFieldKeys.has(key)
    ) continue;
    const skillField = skill.fields.find((field) => field.fieldKey === key);
    let schema: z.ZodTypeAny;
    switch (property.type) {
      case "integer":
      case "number": {
        let numberSchema = z.number();
        if (property.minimum !== undefined) numberSchema = numberSchema.min(property.minimum);
        if (property.maximum !== undefined) numberSchema = numberSchema.max(property.maximum);
        schema = numberSchema;
        break;
      }
      case "boolean":
        schema = z.boolean();
        break;
      default:
        schema = stringSchemaFor(property, skillField?.validation, key);
    }
    shape[key] = required.has(key) ? schema : schema.optional();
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
          const skill = resolveSkillForOperation(live, operation);
          const normalizedArgs = skill ? normalizeFieldValues(skill.fields, typedArgs) : typedArgs;
          assertExecutionAuthorized(deps.gate.current, operation, normalizedArgs);
          const result = await deps.dispatch({
            conversationId: deps.conversationId,
            live,
            operation,
            arguments: normalizedArgs,
            confirmationId: deps.gate.current.confirmationId ?? crypto.randomUUID(),
            reviewVersion: deps.gate.current.reviewVersion,
          });
          return result.message;
        },
      }];
    });
}
