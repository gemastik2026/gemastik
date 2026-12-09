import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { adapterMediaTypeSchema } from "@/lib/lightrag/contracts";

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
      "/v1/workspaces/{workspaceKey}/documents/{documentKey}/derivative",
      "/v1/workspaces/{workspaceKey}/parse-jobs",
      "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}",
      "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/artifacts/{artifactName}",
      "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/manifest",
      "/v1/workspaces/{workspaceKey}/query/stream",
    ]);
    const postParams = contract.paths["/v1/workspaces/{workspaceKey}/documents"].post
      .parameters as unknown[];
    const deleteParams = contract.paths["/v1/workspaces/{workspaceKey}/documents/{documentKey}"]
      .delete.parameters as unknown[];
    function hasIdempotencyRef(p: unknown): p is { $ref: string } | { name: string } {
      if (typeof p !== "object" || p === null) return false;
      return (
        ("$ref" in p &&
          (p as { $ref: string }).$ref === "#/components/parameters/IdempotencyKey") ||
        ("name" in p && (p as { name: string }).name === "Idempotency-Key")
      );
    }
    expect(postParams.some(hasIdempotencyRef)).toBe(true);
    expect(deleteParams.some(hasIdempotencyRef)).toBe(true);
  });

  it("fixes query mode server-side while allowing bounded response instructions", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    const properties = contract.components.schemas.QueryRequest.properties;
    expect(Object.keys(properties)).toEqual(["query", "responseInstructions"]);
    expect(contract.components.schemas.QueryRequest.additionalProperties).toBe(false);
    expect(contract.components.schemas.QueryRequest.required).toEqual(["query"]);
  });

  it("accepts approved image and Office originals only", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    expect(contract.components.schemas.DocumentMetadata.properties.mediaType.enum).toEqual([
      "application/pdf",
      "text/plain",
      "text/markdown",
      "text/x-markdown",
      "text/html",
      "image/png",
      "image/jpeg",
      "image/webp",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ]);
  });

  it("exposes only the signed read-only Office derivative route", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    const route =
      contract.paths["/v1/workspaces/{workspaceKey}/documents/{documentKey}/derivative"];
    expect(Object.keys(route)).toEqual(["get"]);
    expect(route.get.responses["200"].content["application/pdf"]).toBeDefined();
  });

  it("places references before tokens in the shared NDJSON fixture", () => {
    const events = fixture("query-stream.ndjson")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events[0]).toEqual({
      version: 1,
      type: "references",
      references: [
        {
          referenceId: "1",
          documentKey: "4c9a3d04f59bd90a3178e49a68b6f2ced247001686f6820559770fe299bf3345",
        },
      ],
    });
    expect(events.at(-1)).toEqual({ version: 1, type: "done", finishReason: "stop" });
  });

  it("contains the four required parse job paths", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    const parsePaths = [
      "/v1/workspaces/{workspaceKey}/parse-jobs",
      "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}",
      "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/manifest",
      "/v1/workspaces/{workspaceKey}/parse-jobs/{parseJobKey}/artifacts/{artifactName}",
    ];
    for (const path of parsePaths) {
      expect(contract.paths[path]).toBeDefined();
    }
  });

  it("has closed parse schemas", () => {
    const contract = YAML.parse(readFileSync(contractPath, "utf8"));
    expect(contract.components.schemas.ParseManifest.additionalProperties).toBe(false);
    expect(contract.components.schemas.ParseJobMetadata.properties.mediaType.enum).toEqual(
      contract.components.schemas.DocumentMetadata.properties.mediaType.enum,
    );
  });
});

describe("adapter media types schema", () => {
  it("accepts all 11 standard MIME types", () => {
    const types = [
      "application/pdf",
      "text/plain",
      "text/markdown",
      "text/x-markdown",
      "text/html",
      "image/png",
      "image/jpeg",
      "image/webp",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ];
    for (const t of types) {
      expect(adapterMediaTypeSchema.parse(t)).toBe(t);
    }
  });

  it("rejects unknown MIME types", () => {
    expect(() => adapterMediaTypeSchema.parse("image/gif")).toThrow();
    expect(() => adapterMediaTypeSchema.parse("application/json")).toThrow();
    expect(() => adapterMediaTypeSchema.parse("video/mp4")).toThrow();
  });
});
