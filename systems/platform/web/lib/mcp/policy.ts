import Ajv, { type Options } from "ajv";
import addFormats from "ajv-formats";

export type ToolAuthorizationInput = {
  offered: boolean;
  active: boolean;
  schemaValid: boolean;
  mutation: boolean;
  confirmed: boolean;
  idempotencyKey?: string | undefined;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createValidator(options: Options = {}) {
  const ajv = new Ajv({ strict: true, ...options });
  addFormats(ajv, { mode: "fast" });
  return ajv;
}

export function authorizeToolCall(input: ToolAuthorizationInput): void {
  if (!input.offered) throw new Error("TOOL_NOT_OFFERED");
  if (!input.active) throw new Error("TOOL_INACTIVE");
  if (!input.schemaValid) throw new Error("TOOL_SCHEMA_INVALID");
  if (input.mutation && !input.confirmed) throw new Error("TOOL_CONFIRMATION_REQUIRED");
  if (input.mutation && (!input.idempotencyKey || !uuid.test(input.idempotencyKey)))
    throw new Error("IDEMPOTENCY_KEY_REQUIRED");
}

export function validateToolArguments(
  schema: object,
  input: unknown,
): { valid: true } | { valid: false; errors: string[] } {
  try {
    const validate = createValidator({
      allErrors: true,
      coerceTypes: false,
      useDefaults: false,
    }).compile(schema);
    return validate(input)
      ? { valid: true }
      : {
          valid: false,
          errors: (validate.errors ?? []).map(
            (error) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`,
          ),
        };
  } catch (error) {
    return { valid: false, errors: [error instanceof Error ? error.message : "schema invalid"] };
  }
}
export function validateToolSchema(schema: unknown): schema is object {
  try {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) return false;
    createValidator().compile(schema);
    return true;
  } catch {
    return false;
  }
}

export type EvaluationEffect = "read" | "mutation";

export function classifyEffect(
  tool: { mutation: boolean } | null,
  classificationRevision: number | null,
  sessionClassificationRevision: number,
): EvaluationEffect {
  if (!tool) return "mutation";
  if (classificationRevision === null || classificationRevision !== sessionClassificationRevision)
    return "mutation";
  return tool.mutation ? "mutation" : "read";
}
