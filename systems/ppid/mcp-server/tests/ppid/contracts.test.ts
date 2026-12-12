import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { createContractValidators } from "../../src/ppid/contracts.js";

const contracts = createContractValidators({
  mcpContractPath: resolve(__dirname, "../../../../../contracts/ppid-mcp-v2.json"),
  integrationContractPath: resolve(__dirname, "../../../contracts/ppid-integration-v1.json"),
});

describe("PpidContractValidators", () => {
  it("loads cross-plane MCP and private Integration contracts from separate owners", () => {
    expect(contracts.toolNames()).toHaveLength(12);
    expect(contracts.operationIds()).toHaveLength(8);
  });

  it("rejects an undeclared upstream field without exposing its value", () => {
    expect(() => {
      contracts.assertIntegrationResponse("validateInformationRequest", {
        valid: true,
        missing_fields: [],
        token: "secret-upstream",
      });
    }).toThrow();
  });

  it("accepts a valid integration response", () => {
    expect(() => {
      contracts.assertIntegrationResponse("validateInformationRequest", {
        valid: true,
        missing_fields: [],
      });
    }).not.toThrow();
  });

  it("accepts a valid MCP tool output envelope", () => {
    expect(() => {
      contracts.assertMcpOutput("ppid.validate_information_request", {
        success: true,
        data: { valid: true, missing_fields: [] },
      });
    }).not.toThrow();
  });

  it("rejects invalid MCP output", () => {
    expect(() => {
      contracts.assertMcpOutput("ppid.validate_information_request", {
        success: true,
        data: { valid: "not-a-boolean" },
      });
    }).toThrow();
  });
});
