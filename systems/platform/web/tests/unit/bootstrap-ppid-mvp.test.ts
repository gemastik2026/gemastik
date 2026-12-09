import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertPpidLivePostcondition,
  buildPpidMvpBootstrap,
  formatPpidBootstrapReport,
  PPID_ADAPTER_COMPOSE_ENDPOINT,
  readPpidBootstrapConfig,
  resolvePpidKnowledgeSpaceLookup,
  resolveKnowledgeSourceLookup,
  resolveActiveKnowledgeSourceLookup,
} from "@/scripts/bootstrap-ppid-mvp";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { assertPpidInstitutionSlug } from "@/lib/mcp/ppid-owner";
import { PPID_ADAPTER_TOOL_NAMES, syncPpidAdapterConnection } from "@/lib/mcp/service";
import { parseSkillMarkdown } from "@/lib/skills/skill-md";
import { validatePackageFilesWithBytes } from "@/lib/skills/validator";
import type { VerifiedActor } from "@/lib/auth/types";
import { createInstitutionManagementContext } from "@/lib/resources/management-context";
import type { PpidAdapterSyncPorts, PpidAdapterToolCatalog } from "@/lib/mcp/service";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

function makeBootstrapInput() {
  const toolsByName = Object.fromEntries(
    PPID_ADAPTER_TOOL_NAMES.map((name) => [name, crypto.randomUUID()]),
  );
  return {
    institutionId: crypto.randomUUID(),
    adminId: crypto.randomUUID(),
    connectionId: crypto.randomUUID(),
    sourceId: crypto.randomUUID(),
    discoveryRevision: 17,
    toolsByName,
    lockVersion: 9,
  };
}

it("buildPpidMvpBootstrap maps every citizen flow to discovered tool IDs", () => {
  const input = makeBootstrapInput();
  const result = buildPpidMvpBootstrap(input);
  const nameById = new Map(Object.entries(input.toolsByName).map(([name, id]) => [id, name]));

  expect(result.agent).toMatchObject({
    id: GLOBAL_AGENT_ID,
    name: "PPID Agent",
    lockVersion: 9,
  });
  expect(result.mcpConnection).toEqual({
    connectionId: input.connectionId,
    revision: 17,
    toolsByName: input.toolsByName,
  });
  expect(
    result.skills.map((skill) => ({
      name: skill.name,
      tools: skill.tools.map((tool) => ({
        name: nameById.get(tool.toolId),
        mutation: tool.mutation,
        requiresConfirmation: tool.requiresConfirmation,
      })),
      requiredFields: skill.fields.filter((field) => field.required).map((field) => field.fieldKey),
    })),
  ).toEqual([
    {
      name: "Permohonan Informasi Publik",
      tools: [
        { name: "ppid.search_public_information", mutation: false, requiresConfirmation: false },
        { name: "ppid.validate_information_request", mutation: false, requiresConfirmation: false },
        { name: "ppid.create_information_request", mutation: true, requiresConfirmation: true },
      ],
      requiredFields: [
        "nama_lengkap",
        "nik",
        "alamat",
        "pekerjaan",
        "no_telpon",
        "email",
        "rincian_informasi",
        "tujuan_penggunaan",
        "cara_memperoleh",
        "cara_mendapatkan_salinan",
      ],
    },
    {
      name: "Pelacakan Status Permohonan",
      tools: [
        { name: "ppid.lookup_status", mutation: false, requiresConfirmation: false },
        {
          name: "ppid.reconcile_information_request",
          mutation: false,
          requiresConfirmation: false,
        },
      ],
      requiredFields: ["ticket_number"],
    },
    {
      name: "Pengajuan Keberatan",
      tools: [
        { name: "ppid.lookup_status", mutation: false, requiresConfirmation: false },
        { name: "ppid.validate_objection", mutation: false, requiresConfirmation: false },
        { name: "ppid.create_objection", mutation: true, requiresConfirmation: true },
      ],
      requiredFields: [
        "nomor_permohonan",
        "nama_lengkap",
        "email",
        "alamat",
        "no_telpon",
        "jenis_keberatan",
        "alasan_keberatan",
        "kasus_posisi",
      ],
    },
  ]);
  expect(
    result.skills
      .flatMap((skill) => skill.tools)
      .every((tool) => Object.values(input.toolsByName).includes(tool.toolId)),
  ).toBe(true);
  expect(result.knowledgeSources).toHaveLength(1);
  expect(result.packages.map((pkg) => pkg.files.map((file) => file.path))).toEqual([
    ["SKILL.md", "agents/openai.yaml", "references/alur-layanan.md", "references/data-dan-tool.md"],
    ["SKILL.md", "agents/openai.yaml", "references/alur-layanan.md", "references/data-dan-tool.md"],
    ["SKILL.md", "agents/openai.yaml", "references/alur-layanan.md", "references/data-dan-tool.md"],
  ]);
  expect(
    result.packages.flatMap((pkg) => pkg.files).some((file) => file.path.includes("README")),
  ).toBe(false);

  const packageValidation = result.packages.map((pkg) => {
    const validated = validatePackageFilesWithBytes(
      pkg.files.map((file, index) => ({
        id: `${pkg.name}-${index}`,
        path: file.path,
        bytes: new TextEncoder().encode(file.text),
      })),
    );
    const skillFile = validated.package.files.find((file) => file.path === "SKILL.md");
    const skillMarkdown = parseSkillMarkdown(skillFile?.text ?? "");
    const dataReference =
      pkg.files.find((file) => file.path === "references/data-dan-tool.md")?.text ?? "";
    return {
      name: pkg.name,
      status: validated.package.validation.status,
      frontmatterName: skillMarkdown.frontmatter.name,
      dataReference,
    };
  });
  expect(
    packageValidation.map(({ name, status, frontmatterName }) => ({
      name,
      status,
      frontmatterName,
    })),
  ).toEqual([
    {
      name: "Permohonan Informasi Publik",
      status: "valid",
      frontmatterName: "permohonan-informasi-publik",
    },
    {
      name: "Pelacakan Status Permohonan",
      status: "valid",
      frontmatterName: "pelacakan-status-permohonan",
    },
    { name: "Pengajuan Keberatan", status: "valid", frontmatterName: "pengajuan-keberatan" },
  ]);
  for (const { dataReference } of packageValidation) {
    for (const toolName of PPID_ADAPTER_TOOL_NAMES) expect(dataReference).toContain(toolName);
    expect(dataReference).toContain("idempotency_key");
    expect(dataReference).toContain("platform");
  }

  for (const pkg of result.packages) {
    const skillMarkdown = pkg.files.find((file) => file.path === "SKILL.md")?.text ?? "";
    const flowReference =
      pkg.files.find((file) => file.path === "references/alur-layanan.md")?.text ?? "";
    const dataReference =
      pkg.files.find((file) => file.path === "references/data-dan-tool.md")?.text ?? "";
    expect(skillMarkdown).toContain("references/alur-layanan.md");
    expect(skillMarkdown).toContain("references/data-dan-tool.md");
    expect(skillMarkdown).toContain("ppid.search_public_information");
    expect(skillMarkdown).toContain("ppid.get_service_statistics");
    expect(skillMarkdown).toMatch(/data contoh.*tidak boleh.*data resmi/is);
    expect(skillMarkdown).toMatch(/ready.*sudah.*diunggah.*jangan.*unggah ulang/is);
    expect(skillMarkdown).toMatch(/jangan.*klaim.*berhasil.*tool/is);
    if (pkg.name === "Permohonan Informasi Publik") {
      expect(flowReference).toMatch(/validasi.*sebelum.*(lampiran|gate|pengajuan)/is);
      expect(flowReference).toMatch(/umpan balik|coba lagi|retry/i);
      expect(flowReference).toMatch(/submit.*gate|gate.*submit/i);
      expect(dataReference).toMatch(/validator.*MCP|MCP.*validasi/i);
      expect(dataReference).toMatch(/perbaiki.*coba|coba.*ulang|umpan balik/i);
    }
    expect(skillMarkdown).not.toContain("read_turn_attachments");
    expect(skillMarkdown).not.toContain("prepare_mcp_attachments");
  }
});

it("buildPpidMvpBootstrap requires every mapped discovered tool ID", () => {
  const input = makeBootstrapInput();
  delete input.toolsByName["ppid.search_public_information"];

  expect(() => buildPpidMvpBootstrap(input)).toThrow(
    "Discovered PPID tool is missing: ppid.search_public_information",
  );
});

it("buildPpidMvpBootstrap attaches unique package drafts to the global agent", () => {
  const input = makeBootstrapInput();
  const first = buildPpidMvpBootstrap(input);
  const second = buildPpidMvpBootstrap(input);
  expect(first.agent.id).toBe(GLOBAL_AGENT_ID);
  expect(second.agent.id).toBe(GLOBAL_AGENT_ID);
  expect(first.skills[0].id).not.toBe(second.skills[0].id);
});

it("requires the bootstrap bearer token and defaults to the Compose PPID endpoint", () => {
  const token = "b".repeat(32);
  expect(readPpidBootstrapConfig({ PPID_ADAPTER_BEARER_TOKEN: token })).toEqual({
    endpoint: PPID_ADAPTER_COMPOSE_ENDPOINT,
    bearerToken: token,
  });
  expect(() => readPpidBootstrapConfig({ PPID_ADAPTER_BEARER_TOKEN: "b".repeat(31) })).toThrow();
  expect(() => readPpidBootstrapConfig({ PPID_MCP_ACCESS_TOKEN: token })).toThrow();
});

it("accepts only the canonical PPID institution slug", () => {
  expect(() => {
    assertPpidInstitutionSlug("ppid");
  }).not.toThrow();
  expect(() => {
    assertPpidInstitutionSlug("pemkab-bojonegoro");
  }).toThrow("PPID_MCP_OWNER_INVALID");
});

it("keeps active PPID bootstrap configuration owned by the PPID institution", () => {
  const rootReadme = readFileSync(path.resolve("../../../README.md"), "utf8");
  const rootEnv = readFileSync(path.resolve("../../../.env.example"), "utf8");
  const platformEnv = readFileSync(path.resolve("../../../systems/platform/.env.example"), "utf8");
  const compose = readFileSync(path.resolve("../../../systems/platform/compose.yml"), "utf8");
  const composeDev = readFileSync(
    path.resolve("../../../systems/platform/compose.dev.yml"),
    "utf8",
  );

  expect(compose).toContain("GOV_AGENT_INSTITUTION_SLUG: ${GOV_AGENT_INSTITUTION_SLUG:-ppid}");
  expect(composeDev).toContain("GOV_AGENT_INSTITUTION_SLUG: ${GOV_AGENT_INSTITUTION_SLUG:-ppid}");
  expect(rootEnv).toContain("GOV_AGENT_INSTITUTION_SLUG=ppid");
  expect(platformEnv).toContain("GOV_AGENT_INSTITUTION_SLUG=ppid");
  expect(rootReadme).toContain("ppid /usr/src/app/systems/platform/web/README.md");
  expect(rootReadme).toContain("ppid https://<host-milik-ppid>/mcp");
  expect(rootReadme).not.toContain("pemkab-bojonegoro /usr/src/app/systems/platform/web/README.md");
  expect(rootReadme).not.toContain("pemkab-bojonegoro https://<host-milik-ppid>/mcp");
});

it("fails closed on a knowledge-source lookup error without exposing provider details", () => {
  const providerError = "permission denied: secret database detail";

  expect(() =>
    resolveKnowledgeSourceLookup({
      data: null,
      error: { message: providerError },
    }),
  ).toThrow("PPID knowledge source lookup failed.");
  expect(() =>
    resolveKnowledgeSourceLookup({
      data: null,
      error: { message: providerError },
    }),
  ).not.toThrow(providerError);
});

it("only treats a successful empty knowledge-source lookup as absent", () => {
  expect(resolveKnowledgeSourceLookup({ data: null, error: null })).toBeNull();
  expect(resolveKnowledgeSourceLookup({ data: { id: "source-1" }, error: null })).toBe("source-1");
});

it("does not reuse an inactive PPID knowledge source", () => {
  expect(
    resolveActiveKnowledgeSourceLookup({
      data: {
        id: "source-inactive",
        is_active: false,
        indexed_revision_id: null,
        active_revision_id: null,
        serving_state: "not_serving",
      },
      error: null,
    }),
  ).toBeNull();
  expect(
    resolveActiveKnowledgeSourceLookup({
      data: {
        id: "source-not-serving",
        is_active: true,
        indexed_revision_id: "revision-1",
        active_revision_id: null,
        serving_state: "not_serving",
      },
      error: null,
    }),
  ).toBeNull();
  expect(
    resolveActiveKnowledgeSourceLookup({
      data: {
        id: "source-active",
        is_active: true,
        indexed_revision_id: "revision-1",
        active_revision_id: "revision-1",
        serving_state: "serving",
      },
      error: null,
    }),
  ).toBe("source-active");
});

it("fails closed when resolving the institution-owned PPID knowledge space", () => {
  expect(() =>
    resolvePpidKnowledgeSpaceLookup({
      data: { id: "space-1" },
      error: null,
    }),
  ).not.toThrow();
  expect(resolvePpidKnowledgeSpaceLookup({ data: { id: "space-1" }, error: null })).toBe("space-1");
  expect(resolvePpidKnowledgeSpaceLookup({ data: null, error: null })).toBeNull();
  expect(() =>
    resolvePpidKnowledgeSpaceLookup({
      data: null,
      error: { message: "permission denied: secret database detail" },
    }),
  ).toThrow("PPID knowledge space lookup failed.");
});

it("reports only safe bootstrap postcondition fields", () => {
  const token = "secret-token-".repeat(4);
  const report = formatPpidBootstrapReport({
    connectionId: "00000000-0000-4000-8000-000000000701",
    discoveryRevision: 12,
    skills: ["Permohonan Informasi Publik", "Pelacakan Status Permohonan", "Pengajuan Keberatan"],
    verification: "passed",
  });
  expect(report).toContain("discoveryRevision");
  expect(report).not.toContain(token);
  expect(report).not.toContain("PPID_ADAPTER_ENDPOINT");
  expect(report).not.toContain("sourceId");
  expect(report).not.toContain("lockVersion");
  expect(Object.keys(JSON.parse(report))).toEqual([
    "connectionId",
    "discoveryRevision",
    "skills",
    "verification",
  ]);
});

const liveConnectionId = "00000000-0000-4000-8000-000000000702";
const canonicalSkillNames = [
  "Permohonan Informasi Publik",
  "Pelacakan Status Permohonan",
  "Pengajuan Keberatan",
] as const;

function makeLivePpidResult(): Pick<LiveGovAgent, "skills" | "tools"> {
  const toolsByName = Object.fromEntries(
    PPID_ADAPTER_TOOL_NAMES.map((name) => [name, crypto.randomUUID()]),
  );
  return {
    skills: canonicalSkillNames.map((name) => ({
      name,
      packageRevisionId: crypto.randomUUID(),
    })),
    tools: PPID_ADAPTER_TOOL_NAMES.map((name) => ({
      id: toolsByName[name],
      name,
      connectionId: liveConnectionId,
      available: true,
    })),
  } as Pick<LiveGovAgent, "skills" | "tools">;
}

function makeLivePpidToolsByName(live: Pick<LiveGovAgent, "skills" | "tools">) {
  return Object.fromEntries(
    live.tools.map((tool) => [tool.name, tool.id]),
  ) as PpidAdapterToolCatalog;
}

it("rejects a live result missing a canonical PPID Skill", () => {
  const live = makeLivePpidResult();
  live.skills = live.skills.filter((skill) => skill.name !== "Pengajuan Keberatan");

  expect(() => {
    assertPpidLivePostcondition({
      live,
      connectionId: liveConnectionId,
      toolsByName: makeLivePpidToolsByName(live),
    });
  }).toThrow("PPID live Skill postcondition failed.");
});

it("rejects an extra published active Skill at the live-agent boundary", () => {
  const live = makeLivePpidResult();
  live.skills.push({
    ...live.skills[0],
    name: "Legacy PPID Workflow",
    packageRevisionId: crypto.randomUUID(),
  });

  expect(() => {
    assertPpidLivePostcondition({
      live,
      connectionId: liveConnectionId,
      toolsByName: makeLivePpidToolsByName(live),
    });
  }).toThrow("PPID live Skill postcondition failed.");
});

it("rejects an unavailable PPID tool in the live result", () => {
  const live = makeLivePpidResult();
  live.tools[0].available = false;

  expect(() => {
    assertPpidLivePostcondition({
      live,
      connectionId: liveConnectionId,
      toolsByName: makeLivePpidToolsByName(live),
    });
  }).toThrow("PPID live MCP tool postcondition failed.");
});

it("rejects an extra active tool on the PPID adapter connection", () => {
  const live = makeLivePpidResult();
  live.tools.push({ ...live.tools[0], id: crypto.randomUUID(), name: "ppid.extra_tool" });

  expect(() => {
    assertPpidLivePostcondition({
      live,
      connectionId: liveConnectionId,
      toolsByName: makeLivePpidToolsByName(live),
    });
  }).toThrow("PPID live MCP tool postcondition failed.");
});

it("rejects a live PPID tool whose ID differs from discovery", () => {
  const live = makeLivePpidResult();
  const toolsByName = makeLivePpidToolsByName(live);
  live.tools[0].id = crypto.randomUUID();

  expect(() => {
    assertPpidLivePostcondition({
      live,
      connectionId: liveConnectionId,
      toolsByName,
    });
  }).toThrow("PPID live MCP tool postcondition failed.");
});

describe("syncPpidAdapterConnection", () => {
  const actorId = "00000000-0000-4000-8000-000000000701";
  const institutionId = "00000000-0000-4000-8000-000000000702";
  const existingConnectionId = "00000000-0000-4000-8000-000000000703";
  const endpoint = "http://ppid-mcp-server:8001/mcp";
  const bearerToken = "n".repeat(32);

  const membership = {
    institutionId,
    institutionSlug: "ppid",
    institutionName: "PPID",
    institutionLogoUrl: "",
    institutionStatus: "active" as const,
    membershipStatus: "active" as const,
    role: "institution_admin" as const,
  };
  const actor: VerifiedActor = {
    id: actorId,
    email: "admin@example.test",
    displayName: "PPID Admin",
    globalRole: null,
    disabled: false,
    memberships: [membership],
  };
  const management = createInstitutionManagementContext({ actor, membership }, "ppid");

  const pemkabMembership = {
    ...membership,
    institutionSlug: "pemkab-bojonegoro",
    institutionName: "Pemkab Bojonegoro",
  };
  const pemkabManagement = createInstitutionManagementContext(
    {
      actor: { ...actor, memberships: [pemkabMembership] },
      membership: pemkabMembership,
    },
    "pemkab-bojonegoro",
  );

  const syncInput = (token = bearerToken) => ({
    management,
    institutionId,
    endpoint,
    bearerToken: token,
  });

  const makePorts = (
    options: {
      toolCount?: number;
      activeTools?: Array<{ id: string; name: string }>;
    } = {},
  ): PpidAdapterSyncPorts => ({
    findExisting: vi.fn().mockResolvedValue({ id: existingConnectionId }),
    saveConnection: vi.fn().mockResolvedValue({ id: existingConnectionId }),
    checkConnection: vi.fn().mockResolvedValue({
      status: "healthy",
      checkedAt: new Date().toISOString(),
      metadata: {},
    }),
    discoverConnectionTools: vi.fn().mockResolvedValue({
      revision: 4,
      toolCount: options.toolCount ?? 8,
    }),
    loadActiveTools: vi
      .fn()
      .mockResolvedValue(
        options.activeTools ??
          PPID_ADAPTER_TOOL_NAMES.map((name) => ({ id: crypto.randomUUID(), name })),
      ),
  });

  const expectRedactedStageError = async (ports: PpidAdapterSyncPorts, expectedMessage: string) => {
    let caught: unknown;
    try {
      await syncPpidAdapterConnection(syncInput(), ports);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(expectedMessage);
    expect((caught as Error).message).not.toContain(endpoint);
    expect((caught as Error).message).not.toContain(bearerToken);
  };

  it("rejects a Pemkab management context before finding or saving the connection", async () => {
    const ports = makePorts();

    await expect(
      syncPpidAdapterConnection(
        {
          ...syncInput(),
          management: pemkabManagement,
        },
        ports,
      ),
    ).rejects.toThrow("PPID_MCP_OWNER_INVALID");
    expect(ports.findExisting).not.toHaveBeenCalled();
    expect(ports.saveConnection).not.toHaveBeenCalled();
  });

  it("updates an existing connection through ports and returns discovery info", async () => {
    const discoveredIds = Object.fromEntries(
      PPID_ADAPTER_TOOL_NAMES.map((name) => [name, crypto.randomUUID()]),
    );
    const ports: PpidAdapterSyncPorts = {
      findExisting: vi.fn().mockResolvedValue({ id: existingConnectionId }),
      saveConnection: vi.fn().mockResolvedValue({ id: existingConnectionId }),
      checkConnection: vi.fn().mockResolvedValue({
        status: "healthy",
        checkedAt: new Date().toISOString(),
        metadata: {},
      }),
      discoverConnectionTools: vi.fn().mockResolvedValue({ revision: 4, toolCount: 8 }),
      loadActiveTools: vi
        .fn()
        .mockResolvedValue([
          ...PPID_ADAPTER_TOOL_NAMES.map((name) => ({ id: discoveredIds[name], name })),
        ]),
    };

    const result = await syncPpidAdapterConnection(syncInput(), ports);

    expect(ports.saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        id: existingConnectionId,
        management,
        name: "PPID Adapter",
        endpoint,
        authType: "bearer_token",
        bearerToken,
        referenceAdapter: false,
      }),
    );
    expect(ports.findExisting).toHaveBeenCalledBefore(
      ports.saveConnection as ReturnType<typeof vi.fn>,
    );
    expect(ports.saveConnection).toHaveBeenCalledBefore(
      ports.checkConnection as ReturnType<typeof vi.fn>,
    );
    expect(ports.checkConnection).toHaveBeenCalledBefore(
      ports.discoverConnectionTools as ReturnType<typeof vi.fn>,
    );
    expect(result).toEqual({
      connectionId: existingConnectionId,
      revision: 4,
      toolsByName: discoveredIds,
    });
  });

  it.each([7, 9])("rejects discovery count %i", async (toolCount) => {
    const ports = makePorts({ toolCount });

    await expect(syncPpidAdapterConnection(syncInput(), ports)).rejects.toThrow(
      `PPID Adapter discovery returned ${toolCount} tools, expected 8`,
    );
    expect(ports.loadActiveTools).not.toHaveBeenCalled();
  });

  it("rejects an active catalog missing ppid.search_public_information", async () => {
    const activeTools = PPID_ADAPTER_TOOL_NAMES.filter(
      (name) => name !== "ppid.search_public_information",
    ).map((name) => ({ id: crypto.randomUUID(), name }));
    const ports = makePorts({ activeTools });

    await expect(syncPpidAdapterConnection(syncInput(), ports)).rejects.toThrow(
      "PPID Adapter discovery catalog is not the expected eight-tool catalog.",
    );
  });

  it("rejects an active catalog containing ppid.unknown", async () => {
    const activeTools = PPID_ADAPTER_TOOL_NAMES.map((name) => ({
      id: crypto.randomUUID(),
      name: name === "ppid.search_public_information" ? "ppid.unknown" : name,
    }));
    const ports = makePorts({ activeTools });

    await expect(syncPpidAdapterConnection(syncInput(), ports)).rejects.toThrow(
      "PPID Adapter discovery catalog is not the expected eight-tool catalog.",
    );
  });

  it("rejects a duplicate ppid.lookup_status entry", async () => {
    const activeTools = PPID_ADAPTER_TOOL_NAMES.map((name) => ({
      id: crypto.randomUUID(),
      name: name === "ppid.search_public_information" ? "ppid.lookup_status" : name,
    }));
    const ports = makePorts({ activeTools });

    await expect(syncPpidAdapterConnection(syncInput(), ports)).rejects.toThrow(
      "PPID Adapter discovery catalog is not the expected eight-tool catalog.",
    );
  });

  it("rejects an unhealthy connection before discovery", async () => {
    const ports = makePorts();
    (ports.checkConnection as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "unhealthy",
      checkedAt: new Date().toISOString(),
      metadata: {},
    });

    await expect(syncPpidAdapterConnection(syncInput(), ports)).rejects.toThrow(
      "PPID Adapter health check failed",
    );
    expect(ports.discoverConnectionTools).not.toHaveBeenCalled();
  });

  it("redacts provider details from health errors", async () => {
    const ports = makePorts();
    const providerError = `endpoint=${endpoint} bearer=${bearerToken} raw-request=secret`;
    (ports.checkConnection as ReturnType<typeof vi.fn>).mockRejectedValue(new Error(providerError));

    await expectRedactedStageError(ports, "PPID Adapter health check failed.");
  });

  it("redacts provider details from discovery errors", async () => {
    const ports = makePorts();
    const providerError = `endpoint=${endpoint} bearer=${bearerToken} raw-request=secret`;
    (ports.discoverConnectionTools as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error(providerError),
    );

    await expectRedactedStageError(ports, "PPID Adapter discovery failed.");
  });

  it("redacts provider details from active-tool loading errors", async () => {
    const ports = makePorts();
    const providerError = `endpoint=${endpoint} bearer=${bearerToken} raw-request=secret`;
    (ports.loadActiveTools as ReturnType<typeof vi.fn>).mockRejectedValue(new Error(providerError));

    await expectRedactedStageError(ports, "PPID Adapter active-tool loading failed.");
  });

  it("passes a PPID name validator before loading persisted tool IDs", async () => {
    const invalidDiscoveredTools = PPID_ADAPTER_TOOL_NAMES.map((name) => ({
      name: name === "ppid.search_public_information" ? "ppid.unknown" : name,
    }));
    const ports: PpidAdapterSyncPorts = {
      ...makePorts(),
      discoverConnectionTools: vi.fn().mockImplementation((_input, options: unknown) => {
        const validator = (
          options as { validateTools?: (tools: typeof invalidDiscoveredTools) => void } | undefined
        )?.validateTools;
        validator?.(invalidDiscoveredTools);
        return Promise.resolve({ revision: 4, toolCount: 8 });
      }),
    };

    await expect(syncPpidAdapterConnection(syncInput(), ports)).rejects.toThrow(
      "PPID Adapter discovery failed.",
    );
    expect(ports.loadActiveTools).not.toHaveBeenCalled();
  });

  it("rejects a 31-character bearer token before saving", async () => {
    const ports = makePorts();

    await expect(syncPpidAdapterConnection(syncInput("n".repeat(31)), ports)).rejects.toThrow();
    expect(ports.saveConnection).not.toHaveBeenCalled();
  });
});
