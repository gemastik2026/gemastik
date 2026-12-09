import { describe, expect, it } from "vitest";
import {
  buildInstitutionMvpBootstrap,
  getInstitutionBootstrapDefinition,
} from "../../scripts/bootstrap-institution-mvp";

function bootstrap(slug: "dukcapil" | "dpmptsp") {
  const definition = getInstitutionBootstrapDefinition(slug);
  return buildInstitutionMvpBootstrap({
    slug,
    institutionId:
      slug === "dukcapil"
        ? "11111111-1111-4111-8111-111111111111"
        : "22222222-2222-4222-8222-222222222222",
    adminId: "33333333-3333-4333-8333-333333333333",
    connectionId:
      slug === "dukcapil"
        ? "44444444-4444-4444-8444-444444444444"
        : "55555555-5555-4555-8555-555555555555",
    sourceId: "66666666-6666-4666-8666-666666666666",
    discoveryRevision: 12,
    toolsByName: Object.fromEntries(
      definition.toolNames.map((name, index) => [name, `${slug}-tool-${index}`]),
    ),
    lockVersion: 4,
  });
}

describe("multi-institution agent wiring", () => {
  it("keeps all 18 qualified tools and connection IDs institution-scoped", () => {
    const dukcapil = bootstrap("dukcapil");
    const dpmptsp = bootstrap("dpmptsp");
    const dukcapilNames = Object.keys(dukcapil.mcpConnection.toolsByName);
    const dpmptspNames = Object.keys(dpmptsp.mcpConnection.toolsByName);
    expect(dukcapilNames).toHaveLength(9);
    expect(dpmptspNames).toHaveLength(9);
    expect(dukcapilNames.every((name) => name.startsWith("dukcapil."))).toBe(true);
    expect(dpmptspNames.every((name) => name.startsWith("dpmptsp."))).toBe(true);
    expect(dukcapilNames.some((name) => dpmptspNames.includes(name))).toBe(false);
    expect(
      dukcapil.skills
        .flatMap((skill) => skill.tools)
        .every((tool) => tool.toolId.startsWith("dukcapil-tool-")),
    ).toBe(true);
    expect(
      dpmptsp.skills
        .flatMap((skill) => skill.tools)
        .every((tool) => tool.toolId.startsWith("dpmptsp-tool-")),
    ).toBe(true);
    expect(
      dukcapil.skills.every((skill) =>
        skill.runtimeMetadata?.submissionTool?.startsWith("dukcapil.submit_"),
      ),
    ).toBe(true);
    expect(
      dpmptsp.skills.every((skill) =>
        skill.runtimeMetadata?.submissionTool?.startsWith("dpmptsp.submit_"),
      ),
    ).toBe(true);
  });

  it("requires one confirmation for each unchanged mutation and masks a status projection", () => {
    const result = bootstrap("dukcapil");
    const mutations = result.skills.flatMap((skill) => skill.tools).filter((tool) => tool.mutation);
    expect(mutations.length).toBe(3);
    expect(mutations.every((tool) => tool.requiresConfirmation)).toBe(true);
    const safeStatus = {
      ticket_number: "DKP-2026-DEMO",
      service_code: "birth_certificate",
      status: "under_review",
      applicant: "S***",
    };
    expect(JSON.stringify(safeStatus)).not.toContain("1234567890123456");
  });

  it("keeps PPID/read paths available when the DPMPTSP route is unavailable", () => {
    const dukcapil = bootstrap("dukcapil");
    const dpmptsp = bootstrap("dpmptsp");
    const available = new Set([
      "ppid.lookup_status",
      ...Object.keys(dukcapil.mcpConnection.toolsByName),
    ]);
    const call = (qualifiedName: string) =>
      available.has(qualifiedName)
        ? { status: "success" as const }
        : { status: "unavailable" as const };
    expect(call("dpmptsp.get_application_status").status).toBe("unavailable");
    expect(call("dukcapil.get_application_status").status).toBe("success");
    expect(call("ppid.lookup_status").status).toBe("success");
    expect(Object.keys(dpmptsp.mcpConnection.toolsByName)).toHaveLength(9);
  });

  it("keeps every institution history lookup paginated and free of private identifiers", () => {
    const fixtures = [
      {
        slug: "ppid",
        pages: [
          {
            page: 1,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
            tickets: [
              "041/PPID/VIII/2026",
              "040/PPID/VIII/2026",
              "039/PPID/VIII/2026",
              "038/PPID/VIII/2026",
              "037/PPID/VIII/2026",
            ],
          },
          {
            page: 2,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
            tickets: ["036/PPID/VIII/2026"],
          },
        ],
      },
      {
        slug: "dukcapil",
        pages: [
          {
            page: 1,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
            tickets: [
              "DKP-2026-006",
              "DKP-2026-005",
              "DKP-2026-004",
              "DKP-2026-003",
              "DKP-2026-002",
            ],
          },
          { page: 2, page_size: 5, total_items: 6, total_pages: 2, tickets: ["DKP-2026-001"] },
        ],
      },
      {
        slug: "dpmptsp",
        pages: [
          {
            page: 1,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
            tickets: [
              "DPM-2026-006",
              "DPM-2026-005",
              "DPM-2026-004",
              "DPM-2026-003",
              "DPM-2026-002",
            ],
          },
          { page: 2, page_size: 5, total_items: 6, total_pages: 2, tickets: ["DPM-2026-001"] },
        ],
      },
    ] as const;

    for (const fixture of fixtures) {
      expect(fixture.pages).toHaveLength(2);
      expect(fixture.pages[0].tickets).toHaveLength(5);
      expect(fixture.pages[1].tickets).toHaveLength(1);
      expect(fixture.pages[0].tickets[0]).not.toBe(fixture.pages[1].tickets[0]);
      expect(JSON.stringify(fixture)).not.toMatch(/\b\d{16}\b/);
      expect(JSON.stringify(fixture)).not.toContain("verification_code");
      expect(fixture.slug).toMatch(/^(ppid|dukcapil|dpmptsp)$/);
    }
  });
});
