import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { Ajv } = require("ajv") as typeof import("ajv");
const addFormats: (ajv: import("ajv").Ajv) => import("ajv").Ajv = require("ajv-formats");

const ajv = new Ajv({ strict: true, allErrors: true });
addFormats(ajv);

ajv.addKeyword({
  keyword: "transient",
  schemaType: "boolean",
});

export function loadContracts(contractsDir: string) {
  const integrationPath = path.join(contractsDir, "ppid-integration-v1.json");
  const mcpPath = path.join(contractsDir, "ppid-mcp-v2.json");

  if (!fs.existsSync(integrationPath)) throw new Error(`Missing: ${integrationPath}`);
  if (!fs.existsSync(mcpPath)) throw new Error(`Missing: ${mcpPath}`);

  const integration = JSON.parse(fs.readFileSync(integrationPath, "utf8"));
  const mcp = JSON.parse(fs.readFileSync(mcpPath, "utf8"));

  for (const [, schema] of Object.entries(mcp.$defs)) {
    ajv.compile(schema as object);
  }

  return { integration, mcp, ajv };
}
