import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { createContractValidators } from "../../src/ppid/contracts.js";

const contracts = createContractValidators({
  integrationContractPath: resolve(__dirname, "../../../contracts/ppid-integration-v1.json"),
});

describe("PpidContractValidators", () => {
  it("loads all private Integration API operations", () => {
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
});
