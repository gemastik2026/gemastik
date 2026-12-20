import fs from "node:fs";
import AjvModule from "ajv";
import addFormats from "ajv-formats";
import type { Ajv as AjvInstance, AnySchema } from "ajv";
import { z } from "zod";
import { PpidError } from "./errors.js";

export type PpidContractValidators = {
  operationIds(): readonly string[];
  assertIntegrationRequest(operationId: string, value: unknown): void;
  assertIntegrationResponse(operationId: string, value: unknown): void;
};

function createAjv(): AjvInstance {
  const ajv = new AjvModule({ strict: true, allErrors: true });
  addFormats(ajv);
  ajv.addKeyword({ keyword: "transient", schemaType: "boolean" });
  return ajv;
}

function isAjvSchema(value: unknown): value is AnySchema {
  return (
    typeof value === "boolean" ||
    (typeof value === "object" && value !== null && !Array.isArray(value))
  );
}

function requireSchema(value: unknown): AnySchema {
  if (!isAjvSchema(value)) {
    throw new PpidError("UPSTREAM_CONTRACT_INVALID", "Upstream contract schema is invalid", false);
  }
  return value;
}

const integrationContractSchema = z.object({
  operations: z
    .array(
      z.object({
        operationId: z.string(),
        requestSchema: z.unknown(),
        responseSchema: z.unknown(),
      }),
    )
    .optional(),
  $defs: z.record(z.string(), z.unknown()).optional(),
});

function registerDefs(ajv: AjvInstance, defs: Record<string, unknown> | undefined): void {
  if (!defs) return;
  for (const [key, schema] of Object.entries(defs)) {
    ajv.addSchema(requireSchema(schema), `#/$defs/${key}`);
  }
}

export function createContractValidators(options: {
  integrationContractPath: string;
}): PpidContractValidators {
  const integrationRaw = integrationContractSchema.parse(
    JSON.parse(fs.readFileSync(options.integrationContractPath, "utf8")),
  );

  const integrationAjv = createAjv();
  registerDefs(integrationAjv, integrationRaw.$defs);

  const requestValidators = new Map<string, ReturnType<(typeof integrationAjv)["compile"]>>();
  const responseValidators = new Map<string, ReturnType<(typeof integrationAjv)["compile"]>>();
  for (const op of integrationRaw.operations ?? []) {
    requestValidators.set(op.operationId, integrationAjv.compile(requireSchema(op.requestSchema)));
    responseValidators.set(
      op.operationId,
      integrationAjv.compile(requireSchema(op.responseSchema)),
    );
  }

  function assert(
    validate: ReturnType<(typeof integrationAjv)["compile"]> | undefined,
    value: unknown,
  ): void {
    if (!validate) {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        "Upstream contract validation failed",
        false,
      );
    }
    if (!validate(value)) {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        "Upstream contract validation failed",
        false,
      );
    }
  }

  const operationIds = () => (integrationRaw.operations ?? []).map((o) => o.operationId).sort();

  return {
    operationIds,
    assertIntegrationRequest(operationId: string, value: unknown) {
      assert(requestValidators.get(operationId), value);
    },
    assertIntegrationResponse(operationId: string, value: unknown) {
      assert(responseValidators.get(operationId), value);
    },
  };
}
