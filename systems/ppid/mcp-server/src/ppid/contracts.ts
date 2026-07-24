import { createRequire } from "node:module";
import fs from "node:fs";
import { PpidError } from "./errors.js";

const require = createRequire(import.meta.url);
const { Ajv } = require("ajv") as typeof import("ajv");
const addFormats: (ajv: import("ajv").Ajv) => import("ajv").Ajv = require("ajv-formats");

export type PpidContractValidators = {
  operationIds(): readonly string[];
  toolNames(): readonly string[];
  assertIntegrationRequest(operationId: string, value: unknown): void;
  assertIntegrationResponse(operationId: string, value: unknown): void;
  assertMcpOutput(toolName: string, value: unknown): void;
};

function createAjv(): import("ajv").Ajv {
  const ajv = new Ajv({ strict: true, allErrors: true });
  addFormats(ajv);
  ajv.addKeyword({ keyword: "transient", schemaType: "boolean" });
  return ajv;
}

function registerDefs(
  ajv: import("ajv").Ajv,
  defs: Record<string, unknown> | undefined,
): void {
  if (!defs) return;
  for (const [key, schema] of Object.entries(defs)) {
    ajv.addSchema(schema as object, `#/$defs/${key}`);
  }
}

export function createContractValidators(options: {
  mcpContractPath: string;
  integrationContractPath: string;
}): PpidContractValidators {
  const mcpRaw = JSON.parse(fs.readFileSync(options.mcpContractPath, "utf8")) as {
    tools?: Array<{ name: string; outputSchema: Record<string, unknown> }>;
    $defs?: Record<string, unknown>;
  };
  const integrationRaw = JSON.parse(
    fs.readFileSync(options.integrationContractPath, "utf8"),
  ) as {
    operations?: Array<{
      operationId: string;
      requestSchema: Record<string, unknown>;
      responseSchema: Record<string, unknown>;
    }>;
    $defs?: Record<string, unknown>;
  };

  const mcpAjv = createAjv();
  registerDefs(mcpAjv, mcpRaw.$defs);

  const integrationAjv = createAjv();
  registerDefs(integrationAjv, integrationRaw.$defs);

  const toolValidators = new Map<string, ReturnType<(typeof mcpAjv)["compile"]>>();
  for (const tool of mcpRaw.tools ?? []) {
    const validate = mcpAjv.compile(tool.outputSchema as object);
    toolValidators.set(tool.name, validate);
  }

  const requestValidators = new Map<string, ReturnType<(typeof integrationAjv)["compile"]>>();
  const responseValidators = new Map<string, ReturnType<(typeof integrationAjv)["compile"]>>();
  for (const op of integrationRaw.operations ?? []) {
    requestValidators.set(
      op.operationId,
      integrationAjv.compile(op.requestSchema as object),
    );
    responseValidators.set(
      op.operationId,
      integrationAjv.compile(op.responseSchema as object),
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

  const toolNames = () =>
    (mcpRaw.tools ?? []).map((t) => t.name).sort();

  const operationIds = () =>
    (integrationRaw.operations ?? []).map((o) => o.operationId).sort();

  return {
    toolNames,
    operationIds,
    assertIntegrationRequest(operationId: string, value: unknown) {
      assert(requestValidators.get(operationId), value);
    },
    assertIntegrationResponse(operationId: string, value: unknown) {
      assert(responseValidators.get(operationId), value);
    },
    assertMcpOutput(toolName: string, value: unknown) {
      assert(toolValidators.get(toolName), value);
    },
  };
}
