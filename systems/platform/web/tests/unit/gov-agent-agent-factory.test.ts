import { describe, expect, it, vi } from "vitest";
import { run } from "@openai/agents";
import { buildGovConversationAgent, type RunControl } from "@/lib/gov-agent/agent-factory";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import { ScriptedModel } from "@/lib/gov-agent/scripted-model";
import type { StreamEvent } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";
import { createGovSkillRegistry } from "@/lib/gov-agent/skill-runtime";
import { createSkillResourceReader } from "@/lib/gov-agent/skill-resource-repository";
import { sha256 } from "@/lib/skills/checksum";

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1",
    agentId: "a1",
    agentLockVersion: 1,
    name: "Agen PPID",
    description: "",
    instructions: "",
    fallbackMessage: "fallback",
    accessPolicies: [],
    documentPolicies: [],
    skills: [
      {
        id: "skill-1",
        name: "Permohonan",
        description: "Ajukan permohonan",
        instructions: "",
        fields: [
          {
            id: "field-1",
            fieldKey: "request",
            label: "Permintaan",
            fieldType: "text",
            required: true,
            sortOrder: 1,
            validation: {},
          },
        ],
        runtimeMetadata: {
          serviceCode: "request",
          requirementsTool: "ppid.get_requirements",
          validationTool: "ppid.validate_request",
          submissionTool: "ppid.submit_request",
          statusTool: "ppid.lookup_status",
        },
        packageRevisionId: "revision-1",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1",
        ownerScope: "institution",
        connectionId: "conn-1",
        name: "ppid.lookup_status",
        runtimeName: "ppid/ppid.lookup_status",
        description: "",
        inputSchema: {},
        mutation: false,
        requiresConfirmation: false,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
      {
        id: "t2",
        ownerScope: "institution",
        connectionId: "conn-1",
        name: "ppid.submit_request",
        runtimeName: "ppid.submit_request",
        description: "",
        inputSchema: {
          type: "object",
          properties: { request: { type: "string" } },
          required: ["request"],
        },
        mutation: true,
        requiresConfirmation: true,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
    mcpEndpoints: [
      {
        connectionId: "conn-1",
        url: "http://ppid-mcp:3001/mcp",
        headers: { authorization: "Bearer x" },
      },
    ],
  };
}

function harness() {
  const events: StreamEvent[] = [];
  const control: RunControl = {
    handoffRequested: null,
    knowledgeAnswer: null,
    attachmentAnswer: null,
    mutationOutcome: null,
    mutationResult: null,
  };
  const built = buildGovConversationAgent({
    live: live(),
    conversationId: "conv-1",
    gate: { current: initialGateState() },
    attachments: [],
    signal: new AbortController().signal,
    sink: { emit: (event) => events.push(event) },
    control,
    deps: {
      answerInformation: async ({ onToken, onCitation }) => {
        onToken("Jawaban ");
        onToken("resmi.");
        onCitation({ sourceId: crypto.randomUUID(), title: "UU 14/2008", location: {} });
        return { text: "Jawaban resmi.", citations: [] };
      },
      dispatch: async () => ({ outcome: "submitted", message: "ok" }),
      mcpServerFactory: (endpoint, allowedTools) =>
        ({
          kind: "fake-mcp",
          endpoint,
          allowedTools,
          connect: async () => {},
          close: async () => {},
        }) as never,
    },
  });
  return { events, control, built };
}

describe("buildGovConversationAgent", () => {
  it("registers activation and guarded resource tools only for a runtime catalog", async () => {
    const base = live();
    const body = new TextEncoder().encode("referensi layanan");
    const skillId = "00000000-0000-4000-8000-000000000099";
    const revisionId = "00000000-0000-4000-8000-000000000098";
    const runtime = createGovSkillRegistry({
      ...base,
      skills: [
        {
          ...base.skills[0],
          id: skillId,
          name: "pdf-processing",
          description: "Baca PDF",
          instructions: "Ikuti referensi.",
          packageRevisionId: revisionId,
          resources: [
            {
              path: "references/alur.md",
              mimeType: "text/markdown",
              byteSize: body.byteLength,
              checksum: sha256(body),
              isText: true,
            },
          ],
        },
      ],
    });
    const reader = createSkillResourceReader({
      locations: [
        {
          skillId,
          revisionId,
          path: "references/alur.md",
          mimeType: "text/markdown",
          byteSize: body.byteLength,
          checksum: sha256(body),
          isText: true,
          storageKey: "resource",
        },
      ],
      isActive: (id, revision) => runtime.isActive(id, revision),
      downloadObject: async () => body,
    });
    const events: StreamEvent[] = [];
    const built = buildGovConversationAgent({
      live: {
        ...base,
        skills: [
          {
            ...base.skills[0],
            id: skillId,
            name: "pdf-processing",
            description: "Baca PDF",
            instructions: "Ikuti referensi.",
            packageRevisionId: revisionId,
          },
        ],
      },
      conversationId: "conv-skill",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: (event) => events.push(event) },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        skillRuntime: runtime,
        skillResourceReader: reader,
      },
    });
    const names = (built.agent.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(names).toContain("activate_skill");
    expect(names).toContain("read_skill_resource");
    const activation = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }>
    ).find((tool) => tool.name === "activate_skill")!;
    await expect(activation.execute({ name: "pdf-processing" })).resolves.toContain(
      "Ikuti referensi.",
    );
    const resource = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }>
    ).find((tool) => tool.name === "read_skill_resource")!;
    await expect(
      resource.execute({
        skill: "pdf-processing",
        path: "references/alur.md",
        offset: 0,
        limit: 100,
      }),
    ).resolves.toContain("referensi layanan");
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_status",
          tool: "activate_skill",
          status: "succeeded",
        }),
      ]),
    );
  });

  it("resolves a resource from the canonical Skill name after activation", async () => {
    const base = live();
    const body = new TextEncoder().encode("referensi layanan");
    const skillId = "00000000-0000-4000-8000-000000000099";
    const revisionId = "00000000-0000-4000-8000-000000000098";
    const runtime = createGovSkillRegistry({
      ...base,
      skills: [
        {
          ...base.skills[0],
          id: skillId,
          name: "pdf-processing",
          description: "Baca PDF",
          instructions: "Ikuti referensi.",
          packageRevisionId: revisionId,
          resources: [
            {
              path: "references/alur.md",
              mimeType: "text/markdown",
              byteSize: body.byteLength,
              checksum: sha256(body),
              isText: true,
            },
          ],
        },
      ],
    });
    const resourceReader = vi.fn(
      createSkillResourceReader({
        locations: [
          {
            skillId,
            revisionId,
            path: "references/alur.md",
            mimeType: "text/markdown",
            byteSize: body.byteLength,
            checksum: sha256(body),
            isText: true,
            storageKey: "resource",
          },
        ],
        isActive: (id, revision) => runtime.isActive(id, revision),
        downloadObject: async () => body,
      }),
    );
    const model = new ScriptedModel([
      { kind: "tool_call", tool: "activate_skill", arguments: { name: "pdf-processing" } },
      {
        kind: "tool_call",
        tool: "read_skill_resource",
        arguments: { skill: "pdf-processing", path: "references/alur.md" },
      },
      { kind: "text", text: "Referensi berhasil dibaca." },
    ]);
    const built = buildGovConversationAgent({
      live: {
        ...base,
        mcpEndpoints: [],
        skills: [
          {
            ...base.skills[0],
            id: skillId,
            name: "pdf-processing",
            description: "Baca PDF",
            instructions: "Ikuti referensi.",
            packageRevisionId: revisionId,
          },
        ],
      },
      conversationId: "conv-skill-resource-contract",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        model,
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        skillRuntime: runtime,
        skillResourceReader: resourceReader,
      },
    });

    const result = await run(built.agent, "Jelaskan referensi layanan.");

    expect(result.finalOutput).toBe("Referensi berhasil dibaca.");
    expect(resourceReader).toHaveBeenCalledWith(
      expect.objectContaining({
        skillId,
        revisionId,
        path: "references/alur.md",
        offset: 0,
      }),
    );
  });

  it("accepts the model's annotated resource tool alias", async () => {
    const base = live();
    const body = new TextEncoder().encode("referensi layanan");
    const skillId = "00000000-0000-4000-8000-000000000099";
    const revisionId = "00000000-0000-4000-8000-000000000098";
    const runtime = createGovSkillRegistry({
      ...base,
      skills: [
        {
          ...base.skills[0],
          id: skillId,
          name: "pdf-processing",
          description: "Baca PDF",
          instructions: "Ikuti referensi.",
          packageRevisionId: revisionId,
          resources: [
            {
              path: "references/alur.md",
              mimeType: "text/markdown",
              byteSize: body.byteLength,
              checksum: sha256(body),
              isText: true,
            },
          ],
        },
      ],
    });
    const resourceReader = vi.fn(
      createSkillResourceReader({
        locations: [
          {
            skillId,
            revisionId,
            path: "references/alur.md",
            mimeType: "text/markdown",
            byteSize: body.byteLength,
            checksum: sha256(body),
            isText: true,
            storageKey: "resource",
          },
        ],
        isActive: (id, revision) => runtime.isActive(id, revision),
        downloadObject: async () => body,
      }),
    );
    const built = buildGovConversationAgent({
      live: {
        ...base,
        mcpEndpoints: [],
        skills: [
          {
            ...base.skills[0],
            id: skillId,
            name: "pdf-processing",
            description: "Baca PDF",
            instructions: "Ikuti referensi.",
            packageRevisionId: revisionId,
          },
        ],
      },
      conversationId: "conv-skill-resource-alias",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        model: new ScriptedModel([
          { kind: "tool_call", tool: "activate_skill", arguments: { name: "pdf-processing" } },
          {
            kind: "tool_call",
            tool: "read_skill_annotated_resource",
            arguments: { skill: "pdf-processing", path: "references/alur.md" },
          },
          { kind: "text", text: "Referensi berhasil dibaca." },
        ]),
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        skillRuntime: runtime,
        skillResourceReader: resourceReader,
      },
    });

    const result = await run(built.agent, "Jelaskan referensi layanan.");

    expect(result.finalOutput).toBe("Referensi berhasil dibaca.");
    expect(resourceReader).toHaveBeenCalledWith(
      expect.objectContaining({
        skillId,
        revisionId,
        path: "references/alur.md",
        offset: 0,
      }),
    );
  });

  it("serializes side-effectful tool calls instead of allowing parallel mutations", () => {
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
      },
    });

    expect(built.agent.modelSettings.parallelToolCalls).toBe(false);
  });

  it("keeps ordinary tool selection agentic while using stable decoding", () => {
    const { built } = harness();

    expect(built.agent.modelSettings.toolChoice).toBe("auto");
    expect(built.agent.modelSettings.temperature).toBe(0);
  });

  it.each([
    "jelaskan alur permohonan informasi",
    "apa persyaratan dokumen PPID?",
    "cek status permohonan saya",
    "halo",
  ])("keeps tool selection agentic for %s", (text) => {
    void text;
    const { built } = harness();
    expect(built.agent.modelSettings.toolChoice).toBe("auto");
    expect(String(built.agent.instructions)).not.toContain(
      "Panggil tool knowledge_search sekarang",
    );
  });

  it("leaves status tool selection to the model", () => {
    const { built } = harness(false);
    expect(built.agent.modelSettings.toolChoice).toBe("auto");
    expect(String(built.agent.instructions)).not.toContain(
      "Panggil tool `ppid_lookup_status` sekarang sebelum menulis teks apa pun.",
    );
  });

  it("builds an agent with platform tools and one MCP client per endpoint", () => {
    const { built } = harness();
    expect(built.agent.name).toBe("gov-conversation-agent");
    const toolNames = (built.agent.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(toolNames).toContain("knowledge_search");
    expect(toolNames).toContain("request_handoff");
    expect(toolNames).toContain("ppid_submit_request");
    expect(built.mcpServers).toHaveLength(1);
    const fake = built.mcpServers[0] as unknown as {
      endpoint: { url: string };
      allowedTools: string[];
    };
    expect(fake.endpoint.url).toBe("http://ppid-mcp:3001/mcp");
    expect(fake.allowedTools).toEqual(["ppid.lookup_status"]);
  });

  it("does not cache a raw MCP tool list before the allow-list is applied", () => {
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-mcp-cache",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: { dispatch: async () => ({ outcome: "submitted", message: "ok" }) },
    });

    expect((built.mcpServers[0] as unknown as { cacheToolsList: boolean }).cacheToolsList).toBe(
      false,
    );
  });

  it("classifies MCP startup failures as a retryable dependency error", async () => {
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-mcp-startup-failure",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        mcpServerFactory: () =>
          ({
            connect: async () => {
              throw new Error("MCP endpoint DNS lookup failed");
            },
            close: async () => {},
          }) as never,
      },
    });

    await expect(built.connect()).rejects.toMatchObject({
      code: "MCP_UNAVAILABLE",
    });
  });

  it("injects knowledge_search result into run control", async () => {
    const { built, control } = harness();
    const tool = (
      built.agent.tools as unknown as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<string>;
      }>
    ).find((t) => t.name === "knowledge_search")!;
    const result = await tool.execute({ query: "apa itu PPID?" });
    expect(result).toContain("Jawaban resmi.");
    expect(control.knowledgeAnswer).not.toBeNull();
    expect(control.knowledgeAnswer!.text).toBe("Jawaban resmi.");
  });

  it("returns a fallback prompt when official knowledge has no evidence", async () => {
    const events: StreamEvent[] = [];
    const control: RunControl = {
      handoffRequested: null,
      knowledgeAnswer: null,
      attachmentAnswer: null,
      mutationOutcome: null,
      mutationResult: null,
    };
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-empty-knowledge",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: (event) => events.push(event) },
      control,
      deps: {
        answerInformation: async () => ({ text: "", citations: [] }),
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
      },
    });
    const tool = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<string>;
      }>
    ).find((candidate) => candidate.name === "knowledge_search")!;

    const result = await tool.execute({ query: "Siapa bupati Bojonegoro saat ini?" });

    expect(result).toBe("Bukti dari sumber resmi belum ditemukan untuk query ini.");
    expect(result).not.toMatch(/jangan.*knowledge_search lagi/i);
    expect(result).not.toMatch(/fallback prompt/i);
    expect(result).not.toBe(live().fallbackMessage);
    expect(control.knowledgeAnswer).toEqual({ text: "", citations: [] });
    expect(events.filter((event) => event.type === "citation")).toHaveLength(0);
  });

  it("returns a fallback prompt when retrieval throws RETRIEVAL_EMPTY", async () => {
    const events: StreamEvent[] = [];
    const control: RunControl = {
      handoffRequested: null,
      knowledgeAnswer: null,
      attachmentAnswer: null,
      mutationOutcome: null,
      mutationResult: null,
    };
    const retrievalError = Object.assign(new Error("RETRIEVAL_EMPTY"), {
      code: "RETRIEVAL_EMPTY",
    });
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-empty-knowledge-error",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: (event) => events.push(event) },
      control,
      deps: {
        answerInformation: async () => {
          throw retrievalError;
        },
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
      },
    });
    const tool = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<string>;
      }>
    ).find((candidate) => candidate.name === "knowledge_search")!;

    const result = await tool.execute({ query: "berikan analisis anggaran terbaru" });

    expect(result).toBe("Bukti dari sumber resmi belum ditemukan untuk query ini.");
    expect(result).not.toMatch(/jangan.*knowledge_search lagi/i);
    expect(result).not.toMatch(/fallback prompt/i);
    expect(control.knowledgeAnswer).toEqual({ text: "", citations: [] });
    expect(events).toContainEqual({
      version: 1,
      type: "tool_status",
      tool: "knowledge_search",
      status: "succeeded",
    });
    expect(events.some((event) => event.type === "error")).toBe(false);
  });

  it("keeps attachment tools registered when the turn has no attachments", () => {
    const { built } = harness();
    const toolNames = (built.agent.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(toolNames).toContain("read_turn_attachments");
    expect(toolNames).toContain("prepare_mcp_attachments");
    expect(toolNames).not.toContain("suggest_attachment_fields");
  });

  it("does not call the attachment reader when the turn has no attachment catalog", async () => {
    const readAttachments = vi
      .fn()
      .mockResolvedValue({ text: "tidak boleh dipakai", citations: [] });
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-no-attachments-read",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments,
      },
    });

    const tool = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }>
    ).find((candidate) => candidate.name === "read_turn_attachments")!;

    await expect(
      tool.execute({
        query: "Baca dokumen",
        attachmentIds: ["00000000-0000-4000-8000-000000000099"],
      }),
    ).resolves.toMatch(/lampiran.*tersedia|unggah.*lampiran/i);
    expect(readAttachments).not.toHaveBeenCalled();
  });

  it("does not call attachment preparation when the turn has no attachment catalog", async () => {
    const prepareAttachments = vi.fn().mockResolvedValue("tidak boleh dipakai");
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-no-attachments-prepare",
      gate: { current: initialGateState() },
      attachments: [],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        prepareAttachments,
      },
    });

    const tool = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }>
    ).find((candidate) => candidate.name === "prepare_mcp_attachments")!;

    await expect(
      tool.execute({
        operation: "ppid.create_information_request",
        assignments: [
          {
            attachmentId: "00000000-0000-4000-8000-000000000099",
            fieldKey: "ktp",
          },
        ],
      }),
    ).resolves.toMatch(/lampiran.*tersedia|unggah.*lampiran/i);
    expect(prepareAttachments).not.toHaveBeenCalled();
  });

  it("tells the model when attachment tools have no catalog to work with", () => {
    const { built } = harness();
    const instructions = String(built.agent.instructions);

    expect(instructions).toMatch(
      /turn ini.*tidak memiliki.*lampiran|tidak ada.*lampiran.*turn ini/is,
    );
    expect(instructions).toMatch(/jangan.*memanggil.*prepare_mcp_attachments/is);
    expect(instructions).toMatch(/jangan.*mengarang.*(?:id|lampiran)/is);
  });
});

describe("buildGovConversationAgent with attachments", () => {
  it("exposes attachment tools from the full conversation catalog", () => {
    const priorAttachment = {
      id: "00000000-0000-4000-8000-000000000010",
      displayName: "proposal-lama.pdf",
      detectedMime: "application/pdf",
      byteSize: 1000,
      checksum: "a".repeat(64),
      transportReady: true as const,
      contextKind: "document" as const,
      contextState: "ready" as const,
      contextFailureCode: null,
    };
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [priorAttachment],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => ({ text: "Isi dokumen lama.", citations: [] }),
        prepareAttachments: async () => "OK",
      },
    });

    const toolNames = (built.agent.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(toolNames).toContain("read_turn_attachments");
    expect(toolNames).toContain("prepare_mcp_attachments");
    const prepareTool = (built.agent.tools as Array<{ name: string; description?: string }>).find(
      (tool) => tool.name === "prepare_mcp_attachments",
    );
    expect(prepareTool?.description).toMatch(/validator MCP.*sebelum|sebelum.*validator MCP/is);
  });

  it("keeps both retrieval tools available without forcing attachment selection", () => {
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [
        {
          id: "00000000-0000-4000-8000-000000000010",
          displayName: "proposal-lama.pdf",
          detectedMime: "application/pdf",
          byteSize: 1000,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => ({ text: "Isi dokumen lama.", citations: [] }),
      },
    });

    const toolNames = (built.agent.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(toolNames).toContain("knowledge_search");
    expect(toolNames).toContain("read_turn_attachments");
    expect(built.agent.modelSettings.toolChoice).not.toBe("read_turn_attachments");
    expect(String(built.agent.instructions)).toContain("lampiran pada turn saat ini");
    expect(String(built.agent.instructions)).toContain("lampiran siap-baca terbaru");
    expect(String(built.agent.instructions)).toMatch(
      /manifest lampiran.*tersedia|katalog lampiran.*tersedia/is,
    );
    expect(String(built.agent.instructions)).toContain("JANGAN memanggil knowledge_search");
    expect(String(built.agent.instructions)).toContain("siapa penanggung jawab mata kuliah");
  });

  it("teaches each retrieval tool which source has precedence", () => {
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [
        {
          id: "00000000-0000-4000-8000-000000000014",
          displayName: "proposal-baru.pdf",
          detectedMime: "application/pdf",
          byteSize: 1000,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => ({ text: "Isi dokumen.", citations: [] }),
      },
    });

    const tools = built.agent.tools as Array<{ name: string; description?: string }>;
    const knowledge = tools.find((tool) => tool.name === "knowledge_search");
    const reader = tools.find((tool) => tool.name === "read_turn_attachments");
    expect(knowledge?.description).toContain("Jangan gunakan");
    expect(knowledge?.description).toContain("read_turn_attachments");
    expect(reader?.description).toContain("default_attachment_id");
  });

  it("forwards historic image reads as Agents SDK image tool output", async () => {
    const readAttachments = vi.fn().mockResolvedValue({
      text: "Gambar berisi identitas.",
      citations: [],
      images: [
        {
          attachmentId: "att-image",
          dataUrl: "data:image/png;base64,AAAA",
          mimeType: "image/png",
        },
      ],
    });
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [
        {
          id: "att-image",
          displayName: "foto-lama.png",
          detectedMime: "image/png",
          byteSize: 1000,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "native_image",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments,
      },
    });

    const tool = (
      built.agent.tools as unknown as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }>
    ).find((candidate) => candidate.name === "read_turn_attachments")!;
    const result = await tool.execute({
      query: "Apa yang terlihat?",
      attachmentIds: ["att-image"],
    });
    expect(readAttachments).toHaveBeenCalledWith({
      query: "Apa yang terlihat?",
      attachmentIds: ["att-image"],
    });
    expect(result).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "image", image: "data:image/png;base64,AAAA" }),
      ]),
    );
  });

  it("exposes read_turn_attachments and prepare_mcp_attachments with attachments present", () => {
    const events: StreamEvent[] = [];
    const control: RunControl = {
      handoffRequested: null,
      knowledgeAnswer: null,
      attachmentAnswer: null,
      mutationOutcome: null,
      mutationResult: null,
    };
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [
        {
          id: "att-1",
          displayName: "foto.png",
          detectedMime: "image/png",
          byteSize: 1000,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "native_image",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: (event) => events.push(event) },
      control,
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => ({ text: "Isi lampiran.", citations: [] }),
        prepareAttachments: async () => "Review versi 1 dibuat.",
      },
    });

    const toolNames = (built.agent.tools as Array<{ name: string }>).map((tool) => tool.name);
    expect(toolNames).toContain("read_turn_attachments");
    expect(toolNames).toContain("prepare_mcp_attachments");
    expect(toolNames).not.toContain("suggest_attachment_fields");
  });

  it.each(["failed", "unavailable"] as const)(
    "returns the fixed refusal and does not read a %s attachment",
    async (contextState) => {
      const attachmentId =
        contextState === "failed"
          ? "00000000-0000-4000-8000-000000000030"
          : "00000000-0000-4000-8000-000000000031";
      const readAttachments = vi.fn().mockResolvedValue({
        text: "jangan dipakai",
        citations: [],
      });
      const built = buildGovConversationAgent({
        live: live(),
        conversationId: "conv-1",
        gate: { current: initialGateState() },
        attachments: [],
        availableAttachments: [
          {
            id: attachmentId,
            displayName: "arsip.zip",
            detectedMime: "application/zip",
            byteSize: 100,
            checksum: "a".repeat(64),
            transportReady: true,
            contextKind: contextState === "failed" ? "document" : "unavailable",
            contextState,
            contextFailureCode: "INTERNAL_FAILURE_CODE",
          },
        ],
        signal: new AbortController().signal,
        sink: { emit: () => {} },
        control: {
          handoffRequested: null,
          knowledgeAnswer: null,
          attachmentAnswer: null,
          mutationOutcome: null,
          mutationResult: null,
        },
        deps: {
          dispatch: async () => ({ outcome: "submitted", message: "ok" }),
          readAttachments,
        },
      });

      const tool = (
        built.agent.tools as Array<{
          name: string;
          execute: (args: Record<string, unknown>) => Promise<unknown>;
        }>
      ).find((candidate) => candidate.name === "read_turn_attachments")!;

      await expect(
        tool.execute({
          query: "Apa isi file ini?",
          attachmentIds: [attachmentId],
        }),
      ).resolves.toBe("Maaf, saya tidak bisa membaca file format tersebut.");
      expect(readAttachments).not.toHaveBeenCalled();
    },
  );

  it("reads only ready attachments in a mixed readable and unreadable request", async () => {
    const readyId = "00000000-0000-4000-8000-000000000032";
    const failedId = "00000000-0000-4000-8000-000000000033";
    const readAttachments = vi.fn().mockResolvedValue({
      text: "Isi dokumen siap.",
      citations: [],
    });
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [
        {
          id: readyId,
          displayName: "siap.pdf",
          detectedMime: "application/pdf",
          byteSize: 100,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "ready",
          contextFailureCode: null,
        },
        {
          id: failedId,
          displayName: "gagal.pdf",
          detectedMime: "application/pdf",
          byteSize: 100,
          checksum: "b".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "failed",
          contextFailureCode: "MINERU_FAILED",
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments,
      },
    });

    const tool = (
      built.agent.tools as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<unknown>;
      }>
    ).find((candidate) => candidate.name === "read_turn_attachments")!;
    const result = await tool.execute({
      query: "Baca semua file",
      attachmentIds: [readyId, failedId],
    });

    expect(readAttachments).toHaveBeenCalledWith({
      query: "Baca semua file",
      attachmentIds: [readyId],
    });
    expect(result).toContain("Maaf, saya tidak bisa membaca file format tersebut.");
    expect(result).toContain("Isi dokumen siap.");
  });

  it("prepare tool requires explicit attachment IDs and field keys", async () => {
    const control: RunControl = {
      handoffRequested: null,
      knowledgeAnswer: null,
      attachmentAnswer: null,
      mutationOutcome: null,
      mutationResult: null,
    };
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [
        {
          id: "att-1",
          displayName: "foto.png",
          detectedMime: "image/png",
          byteSize: 1000,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "native_image",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control,
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        prepareAttachments: async (input) => {
          expect(input.operation).toBe("ppid.create_information_request");
          expect(input.assignments).toHaveLength(1);
          expect(input.assignments[0].attachmentId).toBe("att-1");
          expect(input.assignments[0].fieldKey).toBe("ktp");
          return "OK";
        },
      },
    });

    const tool = (
      built.agent.tools as unknown as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<string>;
      }>
    ).find((t) => t.name === "prepare_mcp_attachments")!;
    expect(tool).toBeDefined();
    const result = await tool.execute({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
    });
    expect(result).toBe("OK");
  });

  it("persists the review version returned by attachment preparation", async () => {
    const gate = { current: initialGateState() };
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate,
      attachments: [
        {
          id: "att-1",
          displayName: "foto.png",
          detectedMime: "image/png",
          byteSize: 1000,
          checksum: "a".repeat(64),
          transportReady: true,
          contextKind: "native_image",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        prepareAttachments: async () => ({ message: "OK", reviewVersion: 3 }),
      },
    });

    const tool = (
      built.agent.tools as unknown as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<string>;
      }>
    ).find((candidate) => candidate.name === "prepare_mcp_attachments")!;
    await tool.execute({
      operation: "ppid.create_information_request",
      assignments: [{ attachmentId: "att-1", fieldKey: "ktp" }],
    });

    expect(gate.current.reviewVersion).toBe(3);
  });

  it("read tool stores answer in attachmentAnswer control field", async () => {
    const events: StreamEvent[] = [];
    const control: RunControl = {
      handoffRequested: null,
      knowledgeAnswer: null,
      attachmentAnswer: null,
      mutationOutcome: null,
      mutationResult: null,
    };
    const built = buildGovConversationAgent({
      live: live(),
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [
        {
          id: "att-1",
          displayName: "dokumen.pdf",
          detectedMime: "application/pdf",
          byteSize: 5000,
          checksum: "b".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: (event) => events.push(event) },
      control,
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => ({
          text: "Isi dokumen warga.",
          citations: [{ sourceId: "att-1", title: "Dokumen Anda: dokumen.pdf", location: {} }],
        }),
      },
    });

    const tool = (
      built.agent.tools as unknown as Array<{
        name: string;
        execute: (args: Record<string, unknown>) => Promise<string>;
      }>
    ).find((t) => t.name === "read_turn_attachments")!;
    expect(tool).toBeDefined();
    const result = await tool.execute({ query: "Apa isinya?", attachmentIds: ["att-1"] });
    expect(result).toBe("Isi dokumen warga.");
    expect(control.attachmentAnswer).not.toBeNull();
    expect(control.attachmentAnswer!.citations).toHaveLength(1);
  });

  it("executes read-only attachment tools without an approval interruption", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000011";
    const built = buildGovConversationAgent({
      live: { ...live(), mcpEndpoints: [] },
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [
        {
          id: attachmentId,
          displayName: "dokumen.pdf",
          detectedMime: "application/pdf",
          byteSize: 5000,
          checksum: "b".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => ({ text: "Batas layanan 30 hari.", citations: [] }),
        model: new ScriptedModel([
          {
            kind: "tool_call",
            tool: "read_turn_attachments",
            arguments: { query: "Batas layanan?", attachmentIds: [attachmentId] },
          },
          { kind: "text", text: "Batas layanan adalah 30 hari." },
        ]),
      },
    });

    const result = await run(built.agent, "Baca dokumen.");

    expect(result.interruptions).toHaveLength(0);
    expect(result.finalOutput).toBe("Batas layanan adalah 30 hari.");
  });

  it("propagates attachment read failures to the service error boundary", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000012";
    const built = buildGovConversationAgent({
      live: { ...live(), mcpEndpoints: [] },
      conversationId: "conv-1",
      gate: { current: initialGateState() },
      attachments: [],
      availableAttachments: [
        {
          id: attachmentId,
          displayName: "dokumen.pdf",
          detectedMime: "application/pdf",
          byteSize: 5000,
          checksum: "b".repeat(64),
          transportReady: true,
          contextKind: "document",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
      signal: new AbortController().signal,
      sink: { emit: () => {} },
      control: {
        handoffRequested: null,
        knowledgeAnswer: null,
        attachmentAnswer: null,
        mutationOutcome: null,
        mutationResult: null,
      },
      deps: {
        dispatch: async () => ({ outcome: "submitted", message: "ok" }),
        readAttachments: async () => {
          throw Object.assign(new Error("ATTACHMENT_SCOPE_VIOLATION"), {
            code: "ATTACHMENT_SCOPE_VIOLATION",
          });
        },
      },
    });

    const readTool = (
      built.agent.tools as Array<{
        name: string;
        invoke: (runContext: never, input: string) => Promise<unknown>;
      }>
    ).find((candidate) => candidate.name === "read_turn_attachments")!;

    await expect(
      readTool.invoke(
        undefined as never,
        JSON.stringify({ query: "Baca dokumen", attachmentIds: [attachmentId] }),
      ),
    ).rejects.toThrow("ATTACHMENT_SCOPE_VIOLATION");
  });
});
