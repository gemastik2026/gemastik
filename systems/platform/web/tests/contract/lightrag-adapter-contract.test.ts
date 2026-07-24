import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd(), "../../..");
const contractPath = resolve(root, "contracts/lightrag-adapter-v1.openapi.yaml");
const fixture = (name: string) =>
  readFileSync(resolve(root, "contracts/fixtures/lightrag-adapter-v1", name), "utf8");

describe("LightRAG adapter v1 contract", () => {
  it("contains only the approved paths and mutation idempotency headers", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    expect(Object.keys(contract.paths).sort()).toEqual([
      "/health",
      "/ready",
      "/v1/workspaces/{workspaceKey}/documents",
      "/v1/workspaces/{workspaceKey}/documents/{documentKey}",
      "/v1/workspaces/{workspaceKey}/query/stream",
    ]);
    const postParams: any[] = contract.paths["/v1/workspaces/{workspaceKey}/documents"].post.parameters;
    const deleteParams: any[] = contract.paths["/v1/workspaces/{workspaceKey}/documents/{documentKey}"].delete.parameters;
    expect(postParams.some((p) =>
      p.$ref === "#/components/parameters/IdempotencyKey" || p.name === "Idempotency-Key"),
    ).toBe(true);
    expect(deleteParams.some((p) =>
      p.$ref === "#/components/parameters/IdempotencyKey" || p.name === "Idempotency-Key"),
    ).toBe(true);
  });

  it("fixes query mode server-side by exposing no mode or filter field", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    const properties = contract.components.schemas.QueryRequest.properties;
    expect(Object.keys(properties)).toEqual(["query"]);
    expect(contract.components.schemas.QueryRequest.additionalProperties).toBe(false);
  });

  it("places references before tokens in the shared NDJSON fixture", () => {
    const events = fixture("query-stream.ndjson").trim().split("\n").map((line) => JSON.parse(line));
    expect(events[0]).toEqual({
      version: 1,
      type: "references",
      references: [{
        referenceId: "1",
        documentKey: "4c9a3d04f59bd90a3178e49a68b6f2ced247001686f6820559770fe299bf3345",
      }],
    });
    expect(events.at(-1)).toEqual({ version: 1, type: "done", finishReason: "stop" });
  });
});
