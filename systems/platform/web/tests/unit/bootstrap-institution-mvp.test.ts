import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertInstitutionLivePostcondition,
  buildInstitutionMvpBootstrap,
  getInstitutionBootstrapDefinition,
  readInstitutionBootstrapConfig,
  type InstitutionBootstrapInput,
} from "../../scripts/bootstrap-institution-mvp";

function input(slug: "dukcapil" | "dpmptsp"): InstitutionBootstrapInput {
  const definition = getInstitutionBootstrapDefinition(slug);
  const toolsByName = Object.fromEntries(
    definition.toolNames.map((name, index) => [name, `tool-${index + 1}`]),
  );
  return {
    institutionId: "11111111-1111-4111-8111-111111111111",
    adminId: "22222222-2222-4222-8222-222222222222",
    connectionId: "33333333-3333-4333-8333-333333333333",
    sourceId: "44444444-4444-4444-8444-444444444444",
    discoveryRevision: 4,
    toolsByName,
    lockVersion: 7,
    slug,
  };
}

describe("institution MVP bootstrap", () => {
  it("loads as a headless react-server CLI without importing Next client navigation", () => {
    const result = spawnSync(
      resolve(process.cwd(), "../../../node_modules/.bin/tsx"),
      ["--conditions=react-server", "-e", 'import("./scripts/bootstrap-institution-mvp.ts")'],
      { cwd: process.cwd(), encoding: "utf8" },
    );

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("requires an institution-scoped bearer token and supports endpoint rotation", () => {
    const result = readInstitutionBootstrapConfig(
      {
        DUKCAPIL_ADAPTER_ENDPOINT: "https://dukcapil.example.test/mcp",
        DUKCAPIL_ADAPTER_BEARER_TOKEN: "x".repeat(32),
      },
      "dukcapil",
    );
    expect(result).toEqual({
      endpoint: "https://dukcapil.example.test/mcp",
      bearerToken: "x".repeat(32),
    });
    expect(() =>
      readInstitutionBootstrapConfig({ DUKCAPIL_ADAPTER_BEARER_TOKEN: "short" }, "dukcapil"),
    ).toThrow(/32/);
  });

  it("builds three Dukcapil Skills from discovered tool IDs", () => {
    const result = buildInstitutionMvpBootstrap(input("dukcapil"));
    expect(result.skills).toHaveLength(3);
    expect(result.skills.map((skill) => skill.name)).toEqual([
      "Akta Kelahiran",
      "KTP Elektronik",
      "Pindah Domisili",
    ]);
    expect(
      result.skills.every(
        (skill) => skill.knowledge[0]?.sourceId === "44444444-4444-4444-8444-444444444444",
      ),
    ).toBe(true);
    expect(
      result.skills
        .flatMap((skill) => skill.tools)
        .some((tool) => tool.toolId === "tool-5" && tool.mutation),
    ).toBe(true);
    expect(result.skills[0]?.runtimeMetadata).toEqual({
      serviceCode: "birth_certificate",
      requirementsTool: "dukcapil.get_requirements",
      validationTool: "dukcapil.validate_birth_certificate",
      submissionTool: "dukcapil.submit_birth_certificate",
      statusTool: "dukcapil.get_application_status",
    });
    expect(
      result.packages.every((pack) =>
        pack.files.some((file) => file.path === "references/data-dan-tool.md"),
      ),
    ).toBe(true);
  });

  it("keeps DPMPTSP external handoff explicit in the generated Skill", () => {
    const result = buildInstitutionMvpBootstrap(input("dpmptsp"));
    expect(result.skills).toHaveLength(3);
    expect(result.skills.map((skill) => skill.instructions).join(" ")).toMatch(
      /OSS|sistem nasional/i,
    );
    expect(result.mcpConnection.toolsByName["dpmptsp.submit_health_worker_permit"]).toBe("tool-9");
  });

  it("verifies only the selected institution when other institution Skills are live", () => {
    const dukcapil = buildInstitutionMvpBootstrap(input("dukcapil"));
    const dpmptspInput = {
      ...input("dpmptsp"),
      institutionId: "55555555-5555-4555-8555-555555555555",
      connectionId: "66666666-6666-4666-8666-666666666666",
    };
    const dpmptsp = buildInstitutionMvpBootstrap(dpmptspInput);
    const skills = [
      ...dukcapil.skills.map((skill) => ({
        name: skill.name,
        packageRevisionId: skill.packageRevisionId,
        institutionId: dukcapil.agent.institutionId,
        runtimeMetadata: skill.runtimeMetadata,
      })),
      ...dpmptsp.skills.map((skill) => ({
        name: skill.name,
        packageRevisionId: skill.packageRevisionId,
        institutionId: dpmptsp.agent.institutionId,
        runtimeMetadata: skill.runtimeMetadata,
      })),
    ];
    const tools = Object.keys(dukcapil.mcpConnection.toolsByName).map((name) => ({
      name,
      connectionId: dukcapil.mcpConnection.connectionId,
      available: true,
    }));

    expect(() => {
      assertInstitutionLivePostcondition({
        slug: "dukcapil",
        institutionId: dukcapil.agent.institutionId,
        live: { skills, tools },
        connectionId: dukcapil.mcpConnection.connectionId,
        toolsByName: dukcapil.mcpConnection.toolsByName,
      });
    }).not.toThrow();
  });
});
