import fs from "node:fs";
import AjvModule from "ajv";
import addFormats from "ajv-formats";
import type { Ajv as AjvInstance } from "ajv";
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

function registerDefs(ajv: AjvInstance, defs: Record<string, unknown> | undefined): void {
  if (!defs) return;
  for (const [key, schema] of Object.entries(defs)) {
    ajv.addSchema(schema as object, `#/$defs/${key}`);
  }
}

export function createContractValidators(options: {
  integrationContractPath: string;
}): PpidContractValidators {
  const integrationRaw = JSON.parse(fs.readFileSync(options.integrationContractPath, "utf8")) as {
    operations?:
      | Array<{
          operationId: string;
          requestSchema: Record<string, unknown>;
          responseSchema: Record<string, unknown>;
        }>
      | undefined;
    $defs?: Record<string, unknown> | undefined;
  };

  const integrationAjv = createAjv();
  registerDefs(integrationAjv, integrationRaw.$defs);

  const requestValidators = new Map<string, ReturnType<(typeof integrationAjv)["compile"]>>();
  const responseValidators = new Map<string, ReturnType<(typeof integrationAjv)["compile"]>>();
  for (const op of integrationRaw.operations ?? []) {
    requestValidators.set(op.operationId, integrationAjv.compile(op.requestSchema as object));
    responseValidators.set(op.operationId, integrationAjv.compile(op.responseSchema as object));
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
