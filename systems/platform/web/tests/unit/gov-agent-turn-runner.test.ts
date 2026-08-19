import { describe, expect, it, vi } from "vitest";
import {
  MaxTurnsExceededError,
  type Model,
  type ModelRequest,
  type ModelResponse,
  type ResponseStreamEvent,
} from "@openai/agents";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-publishable-key-12345678901234567890",
    SUPABASE_SECRET_KEY: "test-secret-key-12345678901234567890",
    GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 7).toString("base64"),
    OLLAMA_BASE_URL: "http://127.0.0.1:11434",
    OLLAMA_MODEL: "gemma4:26b",
  }),
}));

import { runGovAgentTurn, type TurnBoundary } from "@/lib/gov-agent/turn-runner";
import { initialGateState } from "@/lib/gov-agent/gatekeeper";
import { fingerprintArguments } from "@/lib/gov-agent/argument-fingerprint";
import { ScriptedModel } from "@/lib/gov-agent/scripted-model";
import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import {
  EVALUATION_MAX_TURNS_EXCEEDED,
  filterLiveConfigForEvaluation,
  runEphemeralGovAgentCase,
} from "@/lib/gov-agent/evaluation";
import type { GateState, StreamEvent, TurnInput } from "@/lib/gov-agent/contracts";
import type { LiveGovAgent } from "@/lib/gov-agent/live-agent";

class MaxTurnsModel extends ScriptedModel {
  override async getResponse(): Promise<ModelResponse> {
    throw new MaxTurnsExceededError("Max turns (10) exceeded");
  }
}

class StreamedFallbackModel implements Model {
  readonly name = "streamed-fallback";

  async getResponse(_request: ModelRequest): Promise<ModelResponse> {
    return {
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      output: [{
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "Maaf, tidak paham." }],
      }],
    } as unknown as ModelResponse;
  }

  async *getStreamedResponse(_request: ModelRequest): AsyncIterable<ResponseStreamEvent> {
    yield { type: "output_text_delta", delta: "Maaf, tidak paham." } as unknown as ResponseStreamEvent;
    yield {
      type: "response_done",
      response: {
        id: "streamed-fallback-1",
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        output: [{
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "Maaf, tidak paham." }],
        }],
      },
    } as unknown as ResponseStreamEvent;
  }
}

function live(): LiveGovAgent {
  return {
    institutionId: "inst-1", agentId: "a1", agentLockVersion: 1,
    name: "Agen PPID", description: "", instructions: "", fallbackMessage: "Maaf, tidak paham.",
    accessPolicies: [], documentPolicies: [],
    skills: [
      {
        id: "s1", name: "Permohonan", description: "Ajukan", instructions: "",
        fields: [
          {
            id: "f1", fieldKey: "nik", label: "NIK", fieldType: "text",
            required: true, sortOrder: 1, validation: { minLength: 16, maxLength: 16, pattern: "^[0-9]{16}$" },
          },
        ],
        runtimeMetadata: { submissionTool: "ppid_submit_request" },
        packageRevisionId: "r1",
      },
    ],
    knowledge: [],
    tools: [
      {
        id: "t1", ownerScope: "institution", connectionId: "c1",
        name: "Submit", runtimeName: "ppid_submit_request", description: "",
        inputSchema: { type: "object", properties: { nik: { type: "string" } }, required: ["nik"] },
        mutation: true, requiresConfirmation: true, accessPolicy: null,
        documentPolicies: [], available: true, unavailableReason: null,
      },
    ],
    mcpEndpoints: [],
  };
}

function liveWithStatusTool(): LiveGovAgent {
  const base = live();
  return {
    ...base,
    tools: [
      ...base.tools,
      {
        id: "status-tool",
        ownerScope: "institution",
        connectionId: "status-connection",
        name: "ppid.lookup_status",
        runtimeName: "ppid/ppid.lookup_status",
        description: "Cek status permohonan berdasarkan nomor tiket.",
        inputSchema: {
          type: "object",
          properties: { ticket_number: { type: "string" } },
          required: ["ticket_number"],
          additionalProperties: false,
        },
        mutation: false,
        requiresConfirmation: false,
        accessPolicy: null,
        documentPolicies: [],
        available: true,
        unavailableReason: null,
      },
    ],
    mcpEndpoints: [{
      connectionId: "status-connection",
      url: "http://ppid-mcp:3001/mcp",
      headers: {},
    }],
  };
}

function deps(script: ConstructorParameters<typeof ScriptedModel>[0]) {
  return {
    model: new ScriptedModel(script),
    dispatch: async () => ({ outcome: "submitted" as const, message: "Terkirim. Nomor: T-1" }),
    validateSubmission: async ({ arguments: args }: { arguments: Record<string, unknown> }) => ({
      status: "valid" as const,
      fingerprint: fingerprintArguments(args),
    }),
    answerInformation: async () => ({ text: "Jawaban resmi.", citations: [] }),
    listLinkedFormAttachments: async () => [] as Array<{ attachmentId: string; fieldKey: string }>,
    listPreparedAttachments: async () => [],
    lockAttachmentReview: async () => {},
    invalidateAttachmentReview: async () => {},
    readAttachments: async () => ({ text: "", citations: [] }),
    prepareAttachments: async () => "OK",
    loadHistory: async () => [] as Array<{ id: string; role: "user" | "assistant"; content: string }>,
  };
}

function runTurn(input: {
  turn: TurnInput;
  gateState?: GateState | null;
  runState?: string | null;
  script: ConstructorParameters<typeof ScriptedModel>[0];
  depsOverrides?: Partial<ReturnType<typeof deps>>;
}): Promise<TurnBoundary> {
  return runGovAgentTurn({
    gateState: input.gateState ?? null,
    runState: input.runState ?? null,
    turn: input.turn,
    live: live(),
    conversationId: "conv-1",
    correlationId: "corr-1",
    signal: new AbortController().signal,
    attachments: [],
    deps: { ...deps(input.script), ...input.depsOverrides },
  });
}

describe("runGovAgentTurn — information flow", () => {
  it("keeps status tool selection agentic for a status lookup message", async () => {
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "ppid_lookup_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      },
      { kind: "text", text: "Status permohonan T-1 sedang diproses." },
    ]);
    const server = {
      name: "status-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [{
        name: "ppid.lookup_status",
        description: "Cek status permohonan berdasarkan nomor tiket.",
        inputSchema: {
          type: "object" as const,
          properties: {
            ticket_number: { type: "string" },
            nik: { type: "string", pattern: "^[0-9]{16}$" },
            page: { type: "integer", minimum: 1 },
            page_size: { type: "integer", minimum: 1, maximum: 10 },
          },
          oneOf: [
            { required: ["ticket_number"] },
            { required: ["nik"] },
          ],
          additionalProperties: false,
        },
      }],
      callTool: async () => [{
        type: "text",
        text: JSON.stringify({
          success: true,
          data: {
            items: [{ ticket_number: "T-1", service_code: "information_request", status: "pending" }],
            page: 1,
            page_size: 1,
            total_items: 1,
            total_pages: 1,
          },
        }),
      }],
      invalidateToolsCache: async () => {},
    };
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "Saya lupa nomor tiket, cek semua riwayat saya dengan NIK 1234567890123456",
        attachmentIds: [],
      },
      live: liveWithStatusTool(),
      conversationId: "conv-status-route",
      correlationId: "corr-status-route",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([]),
        model,
        mcpServerFactory: () => server as never,
      },
    });

    expect(model.requests[0]?.modelSettings?.toolChoice).toBe("auto");
    expect(boundary.messages.at(-1)?.content).toContain("Status permohonan T-1");
  });

  it("grounds a status answer in the paginated MCP envelope when model prose drifts", async () => {
    const server = {
      name: "status-grounding-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [{
        name: "ppid.lookup_status",
        description: "Cek status permohonan.",
        inputSchema: { type: "object" as const },
      }],
      callTool: async () => [{
        type: "text",
        text: JSON.stringify({
          success: true,
          data: {
            items: [{ ticket_number: "T-REAL", service_code: "information_request", status: "pending", created_at: "2026-08-15T00:00:00Z" }],
            page: 2,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
          },
        }),
      }],
      invalidateToolsCache: async () => {},
    };
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Tampilkan halaman berikutnya.", attachmentIds: [] },
      live: liveWithStatusTool(),
      conversationId: "conv-status-grounding",
      correlationId: "corr-status-grounding",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([
          { kind: "tool_call", tool: "ppid_lookup_status", arguments: { nik: "1234567890123456", page: 2, page_size: 5 } },
          { kind: "text", text: "Nomor Tiket: T-MODEL-HALLUCINATED" },
        ]),
        mcpServerFactory: () => server as never,
      },
    });

    expect(boundary.messages.at(-1)?.content).toContain("T-REAL");
    expect(boundary.messages.at(-1)?.content).not.toContain("T-MODEL-HALLUCINATED");
  });

  it("normalizes the PPID record_type status shape returned by the live adapter", async () => {
    const server = {
      name: "ppid-record-status-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [{
        name: "ppid.lookup_status",
        description: "Cek status permohonan.",
        inputSchema: { type: "object" as const },
      }],
      callTool: async () => ({
        content: [{
          type: "text",
          text: JSON.stringify({
            success: true,
            data: {
              items: [{
                record_type: "information_request",
                ticket_number: "050/PPID/VIII/2026",
                rincian_informasi: "Rekapitulasi layanan informasi publik semester pertama 2026",
                status: "approved",
                created_at: "2026-08-17T06:27:40.118777Z",
                processed_at: "2026-08-17T06:28:19.171435Z",
                admin_response: "Permohonan disetujui.",
              }],
              page: 1,
              page_size: 10,
              total_items: 1,
              total_pages: 1,
            },
          }),
        }],
        isError: false,
      }),
      invalidateToolsCache: async () => {},
    };
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "Tolong cek status permohonan 050/PPID/VIII/2026 atas nama Nabila Rahmawati.",
        attachmentIds: [],
      },
      live: liveWithStatusTool(),
      conversationId: "conv-status-ppid-record",
      correlationId: "corr-status-ppid-record",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([
          { kind: "tool_call", tool: "ppid_lookup_status", arguments: { ticket_number: "050/PPID/VIII/2026" } },
          { kind: "text", text: "Permohonan Anda sudah disetujui." },
        ]),
        mcpServerFactory: () => server as never,
      },
    });

    expect(boundary.messages.at(-1)?.content).toContain("050/PPID/VIII/2026");
    expect(boundary.messages.at(-1)?.content).toContain("Disetujui");
    expect(boundary.messages.at(-1)?.content).toContain("Permohonan disetujui.");
    expect(boundary.messages.at(-1)?.content).not.toContain("belum dapat diverifikasi");
  });

  it("rejects malformed status pages instead of persisting model prose", async () => {
    const server = {
      name: "malformed-status-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [{
        name: "ppid.lookup_status",
        description: "Cek status permohonan.",
        inputSchema: { type: "object" as const },
      }],
      callTool: async () => [{
        type: "text",
        text: JSON.stringify({
          success: true,
          data: {
            items: [{ ticket_number: "T-REAL" }],
            page: 2,
            page_size: 5,
            total_items: 1,
            total_pages: 1,
          },
        }),
      }],
      invalidateToolsCache: async () => {},
    };
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Cek status saya dengan NIK 1234567890123456", attachmentIds: [] },
      live: liveWithStatusTool(),
      conversationId: "conv-status-malformed",
      correlationId: "corr-status-malformed",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([
          { kind: "tool_call", tool: "ppid_lookup_status", arguments: { nik: "1234567890123456" } },
          { kind: "text", text: "Nomor Tiket: T-MODEL-HALLUCINATED" },
        ]),
        mcpServerFactory: () => server as never,
      },
    });

    expect(boundary.messages.at(-1)?.content).toBe("Status belum dapat diverifikasi dari layanan instansi. Silakan coba lagi.");
    expect(boundary.messages.at(-1)?.content).not.toContain("T-MODEL-HALLUCINATED");
    expect(boundary.messages.at(-1)?.content).not.toContain("T-REAL");
  });

  it("recovers the next page from the trusted MCP server when the model skips the continuation tool", async () => {
    const server = {
      name: "status-recovery-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [],
      callTool: async () => [{
        type: "text",
        text: JSON.stringify({
          success: true,
          data: {
            items: [{ ticket_number: "T-NEXT", service_code: "information_request", status: "pending" }],
            page: 2,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
          },
        }),
      }],
      invalidateToolsCache: async () => {},
    };
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Tampilkan halaman berikutnya.", attachmentIds: [] },
      live: liveWithStatusTool(),
      conversationId: "conv-status-recovery",
      correlationId: "corr-status-recovery",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([{ kind: "text", text: "Nomor Tiket: T-MODEL-HALLUCINATED" }]),
        mcpServerFactory: () => server as never,
        loadHistory: async () => [
          { id: "previous-user", role: "user" as const, content: "Cek dengan NIK 1234567890123456" },
          { id: "previous-assistant", role: "assistant" as const, content: "Berikut riwayat status yang ditemukan (halaman 1 dari 2):" },
        ],
      },
    });

    expect(boundary.messages.at(-1)?.content).toContain("T-NEXT");
    expect(boundary.messages.at(-1)?.content).not.toContain("T-MODEL-HALLUCINATED");
  });

  it("recovers continuation from the institution that owns the prior page", async () => {
    const base = liveWithStatusTool();
    const ppidServer = {
      name: "ppid-status-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [],
      callTool: vi.fn().mockResolvedValue([{
        type: "text",
        text: JSON.stringify({
          success: true,
          data: { items: [], page: 2, page_size: 5, total_items: 0, total_pages: 0 },
        }),
      }]),
      invalidateToolsCache: async () => {},
    };
    const dpmServer = {
      name: "dpm-status-server",
      cacheToolsList: false,
      connect: async () => {},
      close: async () => {},
      listTools: async () => [],
      callTool: vi.fn().mockResolvedValue([{
        type: "text",
        text: JSON.stringify({
          success: true,
          data: {
            items: [{ ticket_number: "DPM-NEXT", service_code: "health_worker_permit", status: "submitted" }],
            page: 2,
            page_size: 5,
            total_items: 6,
            total_pages: 2,
          },
        }),
      }]),
      invalidateToolsCache: async () => {},
    };
    const live: LiveGovAgent = {
      ...base,
      tools: [
        ...base.tools,
        {
          id: "dpm-status-tool",
          ownerScope: "institution",
          connectionId: "dpm-status-connection",
          name: "dpmptsp.get_application_status",
          runtimeName: "dpmptsp/dpmptsp.get_application_status",
          description: "Cek status DPMPTSP.",
          inputSchema: { type: "object" },
          mutation: false,
          requiresConfirmation: false,
          accessPolicy: null,
          documentPolicies: [],
          available: true,
          unavailableReason: null,
        },
      ],
      mcpEndpoints: [
        ...base.mcpEndpoints,
        { connectionId: "dpm-status-connection", url: "http://dpmptsp-mcp:8201/mcp", headers: {} },
      ],
    };
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Tampilkan halaman berikutnya.", attachmentIds: [] },
      live,
      conversationId: "conv-status-recovery-institution",
      correlationId: "corr-status-recovery-institution",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([{ kind: "text", text: "Nomor Tiket: DPM-MODEL-HALLUCINATED" }]),
        mcpServerFactory: (endpoint) => endpoint.connectionId === "dpm-status-connection"
          ? dpmServer as never
          : ppidServer as never,
        loadHistory: async () => [
          { id: "previous-user", role: "user" as const, content: "Cek riwayat DPMPTSP dengan NIK 1234567890123456" },
          { id: "previous-assistant", role: "assistant" as const, content: "Nomor Tiket: DPM-2026-001\nBerikut riwayat status yang ditemukan (halaman 1 dari 2):" },
        ],
      },
    });

    expect(ppidServer.callTool).not.toHaveBeenCalled();
    expect(dpmServer.callTool).toHaveBeenCalledWith("dpmptsp.get_application_status", {
      nik: "1234567890123456",
      page: 2,
      page_size: 5,
    });
    expect(boundary.messages.at(-1)?.content).toContain("DPM-NEXT");
    expect(boundary.messages.at(-1)?.content).not.toContain("DPM-MODEL-HALLUCINATED");
  });

  it("redacts NIK values from assistant messages as a privacy boundary", async () => {
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "Cek status saya dengan NIK 1234567890123456",
        attachmentIds: [],
      },
      live: live(),
      conversationId: "conv-nik-redaction",
      correlationId: "corr-nik-redaction",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([]),
        model: new ScriptedModel([
          { kind: "text", text: "Hasil ditemukan untuk NIK 1234567890123456." },
        ]),
      },
    });

    const assistant = boundary.messages.find((message) => message.role === "assistant");
    expect(assistant?.content).toBe("Hasil ditemukan untuk NIK (disamarkan).");
    expect(assistant?.content).not.toContain("1234567890123456");
  });

  it("lets the model invoke knowledge retrieval for information questions", async () => {
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "knowledge_search",
        arguments: { query: "jelaskan alur permohonan informasi" },
      },
      { kind: "text", text: "Jawaban natural dari model." },
    ]);
    const citation = {
      sourceId: crypto.randomUUID(),
      title: "Alur Permohonan PPID",
      location: { type: "url", url: "https://ppid.example/permohonan" },
      images: ["https://ppid.example/images/alur.png"],
    };
    const answerInformation = vi.fn(async ({ onToken, onCitation }: {
      onToken: (delta: string) => void;
      onCitation: (value: typeof citation) => void;
    }) => {
      onCitation(citation);
      onToken("Jawaban resmi.");
      return { text: "Jawaban resmi.", citations: [citation] };
    });

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "jelaskan alur permohonan informasi", attachmentIds: [] },
      live: live(),
      conversationId: "conv-knowledge-route",
      correlationId: "corr-knowledge-route",
      signal: new AbortController().signal,
      attachments: [],
      deps: { ...deps([]), model, answerInformation },
    });

    expect(answerInformation).toHaveBeenCalledTimes(1);
    expect(model.requests.length).toBeGreaterThan(1);
    expect(boundary.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Jawaban resmi.",
      citations: [citation],
    });
  });

  it("persists the streamed knowledge answer so citation markers survive completion", async () => {
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "knowledge_search",
        arguments: { query: "jelaskan alur permohonan informasi" },
      },
      { kind: "text", text: "Ringkasan penutup tanpa sitasi." },
    ]);
    const citation = {
      sourceId: crypto.randomUUID(),
      referenceId: "1",
      title: "Alur Permohonan PPID",
      location: { type: "url", url: "https://ppid.example/permohonan" },
    };
    const streamedAnswer = "Pengajuan keberatan dapat dilakukan dalam 30 hari kerja [1].";
    const answerInformation = vi.fn(async ({ onToken, onCitation }: {
      onToken: (delta: string) => void;
      onCitation: (value: typeof citation) => void;
    }) => {
      onCitation(citation);
      onToken(streamedAnswer);
      return { text: streamedAnswer, citations: [citation] };
    });

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "jelaskan alur permohonan informasi", attachmentIds: [] },
      live: live(),
      conversationId: "conv-knowledge-citation-persistence",
      correlationId: "corr-knowledge-citation-persistence",
      signal: new AbortController().signal,
      attachments: [],
      deps: { ...deps([]), model, answerInformation },
    });

    expect(boundary.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: streamedAnswer,
      citations: [citation],
    });
  });

  it("streams a plain answer and stays active", async () => {
    const boundary = await runTurn({
      turn: { type: "message", text: "halo", attachmentIds: [] },
      script: [{ kind: "text", text: "Halo! Ada yang bisa dibantu?" }],
    });
    expect(boundary.publicState).toBe("active");
    expect(boundary.terminal).toBe(false);
    expect(boundary.runState).toBeNull();
    const assistant = boundary.messages.find((message) => message.role === "assistant");
    expect(assistant?.content).toContain("Halo!");
    expect(boundary.messages.some((message) => message.role === "user" && message.content === "halo")).toBe(true);
  });

  it("keeps attachment IDs as separate safe metadata on user messages", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000010";
    const boundary = await runTurn({
      turn: { type: "message", text: "Baca file ini", attachmentIds: [attachmentId] },
      script: [{ kind: "text", text: "Sudah saya baca." }],
    });

    const user = boundary.messages.find((message) => message.role === "user");
    const assistant = boundary.messages.find((message) => message.role === "assistant");
    expect(user?.attachmentIds).toEqual([attachmentId]);
    expect(assistant?.attachmentIds).toEqual([]);
    expect(user?.content).not.toContain(attachmentId);
  });

  it("lets the model select the newest ready document for a natural content question", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000013";
    const citation = {
      sourceId: attachmentId,
      title: "Dokumen Anda: 75 SI408 – Software Testing (1).pdf",
      location: {},
    };
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "read_turn_attachments",
        arguments: {
          query: "siapa penanggung jawab mata kuliah ini",
          attachmentIds: [attachmentId],
        },
      },
      { kind: "text", text: "Berdasarkan dokumen, penanggung jawabnya Dr. Indra Kharisma Raharjana, S.Kom., M.T." },
    ]);
    const readAttachments = vi.fn().mockResolvedValue({
      text: "Penanggung jawab: Dr. Indra Kharisma Raharjana, S.Kom., M.T.",
      citations: [citation],
    });
    const attachment: TurnAttachment = {
      id: attachmentId,
      displayName: "75 SI408 – Software Testing (1).pdf",
      detectedMime: "application/pdf",
      byteSize: 109094,
      checksum: "a".repeat(64),
      transportReady: true,
      contextKind: "document",
      contextState: "ready",
      contextFailureCode: null,
    };

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "siapa penanggung jawab mata kuliah ini",
        attachmentIds: [attachmentId],
      },
      live: live(),
      conversationId: "conv-attachment-routing",
      correlationId: "corr-attachment-routing",
      signal: new AbortController().signal,
      attachments: [attachment],
      availableAttachments: [attachment],
      deps: { ...deps([]), model, readAttachments },
    });

    expect(model.requests[0]?.modelSettings?.toolChoice).not.toBe("read_turn_attachments");
    expect(readAttachments).toHaveBeenCalledTimes(1);
    expect(readAttachments).toHaveBeenCalledWith({
      query: "siapa penanggung jawab mata kuliah ini",
      attachmentIds: [attachmentId],
    });
    expect(JSON.stringify(model.requests[0]?.input)).not.toContain(
      "Penanggung jawab: Dr. Indra Kharisma Raharjana, S.Kom., M.T.",
    );
    expect(boundary.messages.at(-1)).toMatchObject({
      content: "Berdasarkan dokumen, penanggung jawabnya Dr. Indra Kharisma Raharjana, S.Kom., M.T.",
      citations: [citation],
    });
  });

  it("answers unreadable selected files without invoking the model", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000011";
    const model = new ScriptedModel([
      { kind: "text", text: "MODEL SHOULD NOT BE CALLED" },
    ]);
    const unreadable: TurnAttachment = {
      id: attachmentId,
      displayName: "Laporkan_Magang_Agile_Testing.md",
      detectedMime: "text/markdown",
      byteSize: 42_000,
      checksum: "a".repeat(64),
      transportReady: true,
      contextKind: "document",
      contextState: "failed",
      contextFailureCode: "PROCESSING_FAILED",
    };

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "bisakah anda baca file ini?",
        attachmentIds: [attachmentId],
      },
      live: live(),
      conversationId: "conv-1",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      attachments: [unreadable],
      availableAttachments: [unreadable],
      deps: { ...deps([]), model },
    });

    expect(boundary.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Maaf, saya tidak bisa membaca file format tersebut.",
    });
    expect(model.requests).toHaveLength(0);
  });

  it("keeps an unreadable selected file available for an explicit MCP delivery request", async () => {
    const attachmentId = "00000000-0000-4000-8000-000000000012";
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "prepare_mcp_attachments",
        arguments: {
          operation: "ppid_submit_request",
          assignments: [{ attachmentId, fieldKey: "ktp" }],
        },
      },
      { kind: "text", text: "File siap digunakan untuk pengajuan." },
    ]);
    const unreadable: TurnAttachment = {
      id: attachmentId,
      displayName: "Laporkan_Magang_Agile_Testing.md",
      detectedMime: "text/markdown",
      byteSize: 42_000,
      checksum: "a".repeat(64),
      transportReady: true,
      contextKind: "document",
      contextState: "failed",
      contextFailureCode: "PROCESSING_FAILED",
    };
    const prepareAttachments = vi.fn().mockResolvedValue("Review dibuat.");

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "kirimkan file ini untuk pengajuan",
        attachmentIds: [attachmentId],
      },
      live: live(),
      conversationId: "conv-1",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      attachments: [unreadable],
      availableAttachments: [unreadable],
      deps: { ...deps([]), model, prepareAttachments },
    });

    expect(prepareAttachments).toHaveBeenCalledWith({
      operation: "ppid_submit_request",
      assignments: [{ attachmentId, fieldKey: "ktp" }],
    });
    expect(boundary.messages.at(-1)?.content).toBe(
      "File siap digunakan untuk pengajuan.",
    );
    expect(model.requests.length).toBeGreaterThan(0);
  });
});

describe("runGovAgentTurn — submission journey", () => {
  const submitCall = { kind: "tool_call", tool: "ppid_submit_request", arguments: { nik: "3201234567890001" } } as const;

  it("keeps defensive attachment preparation available before approval without calling it", async () => {
    const attachmentId = crypto.randomUUID();
    const prepareAttachments = vi.fn(async () => "unexpected preparation");
    const dispatch = vi.fn(async () => ({
      outcome: "submitted" as const,
      message: "Terkirim. Nomor: T-1",
    }));
    const first = await runTurn({
      turn: { type: "message", text: "Data permohonan saya lengkap, silakan ajukan", attachmentIds: [] },
      script: [
        {
          kind: "tool_call",
          tool: "prepare_mcp_attachments",
          arguments: {
            operation: "ppid_submit_request",
            assignments: [{ attachmentId, fieldKey: "ktp" }],
          },
        },
        submitCall,
      ],
      depsOverrides: { prepareAttachments, dispatch },
    });

    expect(first.publicState).toBe("awaiting_consent");
    expect(first.mutationOutcome).toBe("none");
    expect(first.events.some((event) => event.type === "error")).toBe(false);
    expect(prepareAttachments).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();

    const consented = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
      gateState: first.gateState,
      runState: first.runState,
      script: [{ kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
      depsOverrides: { prepareAttachments, dispatch },
    });
    const completed = consented;

    expect(completed.publicState).toBe("completed");
    expect(completed.mutationOutcome).toBe("known");
    expect(completed.messages.some((message) => message.content.includes("T-1"))).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("interrupts on the submit tool and ends the turn with a consent prompt", async () => {
    const boundary = await runTurn({
      turn: { type: "message", text: "nik saya 3201234567890001, tolong ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    expect(boundary.publicState).toBe("awaiting_consent");
    expect(boundary.terminal).toBe(false);
    expect(boundary.runState).not.toBeNull();
    expect(boundary.gateState.pendingPrompt?.kind).toBe("review_consent");
    expect(boundary.gateState.operation).toBe("ppid_submit_request");
    expect(boundary.events.some((event) => event.type === "prompt" && event.prompt.kind === "review_consent")).toBe(true);
  });

  it("rejects an MCP-invalid submission before showing consent or dispatching", async () => {
    const validateSubmission = vi.fn(async () => ({
      status: "invalid" as const,
      message: "MCP_VALIDATION_ERROR: email tidak valid.",
    }));
    const dispatch = vi.fn(async () => ({
      outcome: "submitted" as const,
      message: "Terkirim. Nomor: T-1",
    }));
    const boundary = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall, { kind: "text", text: "Data perlu diperbaiki." }],
      depsOverrides: { validateSubmission, dispatch },
    });

    expect(validateSubmission).toHaveBeenCalledWith(expect.objectContaining({
      operation: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
    }));
    expect(dispatch).not.toHaveBeenCalled();
    expect(boundary.events.some((event) => event.type === "prompt")).toBe(false);
    expect(boundary.publicState).toBe("active");
  });

  it("one summary consent resumes the run without a second prompt", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall, { kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
    });
    const consentId = first.gateState.consentId!;
    const second = await runTurn({
      turn: { type: "consent", consentId, accepted: true },
      gateState: first.gateState,
      runState: first.runState,
      script: [{ kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
    });
    expect(second.publicState).toBe("completed");
    expect(second.terminal).toBe(true);
    expect(second.mutationOutcome).toBe("known");
    expect(second.runState).toBeNull();
    expect(second.messages.some((message) => message.content.includes("T-1"))).toBe(true);
  });

  it("keeps the MCP ticket when the model omits it from final prose", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });

    const second = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
      gateState: first.gateState,
      runState: first.runState,
      script: [{ kind: "text", text: "Permohonan berhasil diproses." }],
      depsOverrides: {
        dispatch: vi.fn(async () => ({
          outcome: "submitted" as const,
          ticketNumber: "T-1",
          message: "Pengajuan berhasil dikirim ke sistem instansi. Nomor tiket: T-1.",
        })),
      },
    });

    expect(second.publicState).toBe("completed");
    expect(second.messages.at(-1)?.content).toContain("T-1");
  });

  it("uses the handoff result instead of model success prose", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });

    const second = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
      gateState: first.gateState,
      runState: first.runState,
      script: [{ kind: "text", text: "Pengajuan berhasil dikirim." }],
      depsOverrides: {
        dispatch: vi.fn(async () => ({
          outcome: "handoff" as const,
          message: "Nomor tiket belum tersedia; diteruskan ke petugas.",
        })),
      },
    });

    expect(second.publicState).toBe("handoff");
    expect(second.messages.at(-1)?.content).toContain("Nomor tiket belum tersedia");
    expect(second.messages.at(-1)?.content).not.toContain("Pengajuan berhasil dikirim");
  });

  it("feeds MCP validation back to the model and re-gates corrected arguments", async () => {
    const model = new ScriptedModel([
      submitCall,
      { kind: "tool_call", tool: "ppid_submit_request", arguments: { nik: "3201234567890002" } },
    ]);
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
      depsOverrides: { model },
    });
    const dispatch = vi.fn()
      .mockResolvedValueOnce({
        outcome: "validation_failed" as const,
        message: "MCP_VALIDATION_ERROR: NIK harus berisi 16 digit.",
      })
      .mockResolvedValue({ outcome: "submitted" as const, message: "Terkirim. Nomor: T-1" });
    const second = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: true },
      gateState: first.gateState,
      runState: first.runState,
      script: [],
      depsOverrides: { dispatch, model },
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(second.publicState).toBe("awaiting_consent");
    expect(second.gateState.pendingArguments).toEqual({ nik: "3201234567890002" });
    expect(second.gateState.checklist.consentRecorded).toBe(false);
    expect(second.gateState.checklist.reviewAcknowledged).toBe(false);
    expect(second.runState).not.toBeNull();
  });

  it("rejects a legacy deterministic gate without a model run state", async () => {
    const confirmationId = crypto.randomUUID();
    const dispatch = vi.fn(async () => ({ outcome: "submitted" as const, message: "Terkirim. Nomor: T-1" }));
    const boundary = await runTurn({
      turn: { type: "confirmation", confirmationId, accepted: true },
      gateState: {
        ...initialGateState(),
        checklist: {
          fieldsComplete: true,
          consentRecorded: true,
          reviewAcknowledged: true,
          confirmationAccepted: false,
        },
        operation: "ppid_submit_request",
        confirmationId,
        pendingArguments: { nik: "3201234567890001" },
        pendingPrompt: {
          kind: "confirmation",
          confirmationId,
          operation: "ppid_submit_request",
          reviewVersion: 0,
          summary: "Siap dikirim",
        },
      },
      script: [],
      depsOverrides: { dispatch },
    });

    expect(boundary.publicState).toBe("failed");
    expect(boundary.terminal).toBe(true);
    expect(boundary.events).toContainEqual(expect.objectContaining({
      type: "error", code: "SNAPSHOT_INVALID", retryable: false,
    }));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("locks the prepared review after the single consent chat reply", async () => {
    const prepared = {
      attachmentId: "00000000-0000-4000-8000-000000000021",
      fieldKey: "ktp",
      operation: "ppid_submit_request",
      reviewVersion: 1,
      displayName: "ktp.pdf",
      detectedMime: "application/pdf",
      byteSize: 123,
      checksum: "a".repeat(64),
      lockedAt: null,
      lockedChecksum: null,
      invalidatedAt: null,
    };
    const lockAttachmentReview = vi.fn(async () => {});
    const dispatch = vi.fn(async () => ({ outcome: "submitted" as const, message: "Terkirim. Nomor: T-1" }));

    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
      depsOverrides: {
        listPreparedAttachments: async () => [prepared],
        lockAttachmentReview,
        dispatch,
      },
    });
    const second = await runTurn({
      turn: { type: "message", text: "ya", attachmentIds: [] },
      gateState: first.gateState,
      runState: first.runState,
      script: [{ kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
      depsOverrides: {
        listPreparedAttachments: async () => [prepared],
        lockAttachmentReview,
        dispatch,
      },
    });
    expect(second.publicState).toBe("completed");
    expect(lockAttachmentReview).toHaveBeenCalledWith({
      conversationId: "conv-1",
      operation: "ppid_submit_request",
      reviewVersion: 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("locks a newly prepared review when an already-consented turn auto-approves", async () => {
    const prepared = {
      attachmentId: "00000000-0000-4000-8000-000000000022",
      fieldKey: "ktp",
      operation: "ppid_submit_request",
      reviewVersion: 1,
      displayName: "ktp.pdf",
      detectedMime: "application/pdf",
      byteSize: 123,
      checksum: "a".repeat(64),
      lockedAt: null,
      lockedChecksum: null,
      invalidatedAt: null,
    };
    const lockAttachmentReview = vi.fn(async () => {});
    const dispatch = vi.fn(async () => ({ outcome: "submitted" as const, message: "Terkirim. Nomor: T-1" }));
    const initiallyPending = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
      depsOverrides: { listPreparedAttachments: async () => [prepared] },
    });
    const alreadyConsented = {
      ...initiallyPending.gateState,
      checklist: {
        fieldsComplete: true,
        consentRecorded: true,
        reviewAcknowledged: true,
        confirmationAccepted: true,
      },
      pendingPrompt: null,
    };

    const completed = await runTurn({
      turn: { type: "message", text: "ajukan lagi", attachmentIds: [] },
      gateState: alreadyConsented,
      script: [submitCall, { kind: "text", text: "Pengajuan terkirim. Nomor: T-1" }],
      depsOverrides: {
        listPreparedAttachments: async () => [prepared],
        lockAttachmentReview,
        dispatch,
      },
    });

    expect(completed.publicState).toBe("completed");
    expect(lockAttachmentReview).toHaveBeenCalledWith({
      conversationId: "conv-1",
      operation: "ppid_submit_request",
      reviewVersion: 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("consent rejected resumes so the agent cancels politely and completes", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    const second = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: false },
      gateState: first.gateState, runState: first.runState,
      script: [{ kind: "text", text: "Baik, pengajuan dibatalkan." }],
    });
    expect(second.publicState).toBe("completed");
    expect(second.terminal).toBe(true);
    expect(second.mutationOutcome).toBe("none");
  });

  it("summary rejection resumes and completes without dispatch", async () => {
    const first = await runTurn({
      turn: { type: "message", text: "ajukan", attachmentIds: [] },
      script: [submitCall],
    });
    const rejected = await runTurn({
      turn: { type: "consent", consentId: first.gateState.consentId!, accepted: false },
      gateState: first.gateState, runState: first.runState,
      script: [{ kind: "text", text: "Baik, pengajuan dibatalkan." }],
    });
    expect(rejected.publicState).toBe("completed");
    expect(rejected.mutationOutcome).toBe("none");
  });

  it("keeps business-invalid values for MCP validation instead of rejecting in the gate", async () => {
    const boundary = await runTurn({
      turn: { type: "message", text: "ajukan dong", attachmentIds: [] },
      script: [
        { kind: "tool_call", tool: "ppid_submit_request", arguments: { nik: "123" } },
      ],
    });
    expect(boundary.publicState).toBe("awaiting_consent");
    expect(boundary.terminal).toBe(false);
    expect(boundary.gateState.pendingArguments).toEqual({ nik: "123" });
  });
});

describe("runGovAgentTurn — failure handling", () => {
  it("lets the model retry knowledge search after an empty retrieval", async () => {
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "knowledge_search",
        arguments: { query: "anggaran terbaru" },
      },
      {
        kind: "tool_call",
        tool: "knowledge_search",
        arguments: { query: "anggaran APBD 2026 resmi" },
      },
      {
        kind: "text",
        text: "APBD 2026 tercantum dalam sumber resmi.",
      },
    ]);
    const retrievalError = Object.assign(new Error("RETRIEVAL_EMPTY"), {
      code: "RETRIEVAL_EMPTY",
    });
    let calls = 0;
    const queries: string[] = [];

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "berikan analisis anggaran terbaru",
        attachmentIds: [],
      },
      live: live(),
      conversationId: "conv-empty-knowledge",
      correlationId: "corr-empty-knowledge",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([]),
        model,
        answerInformation: async ({ query, onCitation }) => {
          queries.push(query);
          calls += 1;
          if (calls === 1) throw retrievalError;
          const citation = { sourceId: "source-2", title: "APBD 2026", location: {} };
          onCitation(citation);
          return { text: "APBD 2026 tercantum dalam sumber resmi.", citations: [citation] };
        },
      },
    });

    expect(boundary.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "APBD 2026 tercantum dalam sumber resmi.",
      citations: [{ sourceId: "source-2", title: "APBD 2026", location: {} }],
    });
    expect(boundary.events.some((event) => event.type === "error" && event.code === "RETRIEVAL_EMPTY")).toBe(false);
    expect(boundary.messages.some((message) => message.content === live().fallbackMessage)).toBe(false);
    expect(queries).toEqual(["anggaran terbaru", "anggaran APBD 2026 resmi"]);
    expect(model.requests).toHaveLength(3);
    expect(boundary.runState).toBeNull();
  });

  it("continues past ten model turns when the agent keeps searching", async () => {
    const searchSteps = Array.from({ length: 11 }, (_, index) => ({
      kind: "tool_call" as const,
      tool: "knowledge_search",
      arguments: { query: `query ${index + 1}` },
    }));
    const model = new ScriptedModel([
      ...searchSteps,
      { kind: "text", text: "Bukti resmi ditemukan pada pencarian terakhir." },
    ]);
    let calls = 0;

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: {
        type: "message",
        text: "cari bukti resmi",
        attachmentIds: [],
      },
      live: live(),
      conversationId: "conv-unbounded-knowledge",
      correlationId: "corr-unbounded-knowledge",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([]),
        model,
        answerInformation: async () => {
          calls += 1;
          if (calls < 11) return { text: "", citations: [] };
          return { text: "Bukti resmi ditemukan pada pencarian terakhir.", citations: [] };
        },
      },
    });

    expect(boundary.publicState).toBe("completed");
    expect(boundary.events.some((event) => event.type === "error" && event.code === "INTERNAL_ERROR")).toBe(false);
    expect(model.requests).toHaveLength(12);
    expect(boundary.messages.at(-1)?.content).toBe("Bukti resmi ditemukan pada pencarian terakhir.");
  });

  it("reports max-turn guard as an error instead of emitting the configured fallback message", async () => {
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "halo", attachmentIds: [] },
      live: live(),
      conversationId: "conv-max-turns",
      correlationId: "corr-max-turns",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([]),
        model: new MaxTurnsModel([]),
      },
    });

    expect(boundary.messages.some((message) => message.content === live().fallbackMessage)).toBe(false);
    expect(boundary.events).toContainEqual({
      version: 1,
      type: "error",
      code: "INTERNAL_ERROR",
      retryable: true,
    });
  });

  it("maps a corrupt run state to SNAPSHOT_INVALID and fails the conversation", async () => {
    const promptConfirmationId = crypto.randomUUID();
    const boundary = await runTurn({
      turn: { type: "confirmation", confirmationId: promptConfirmationId, accepted: true },
      gateState: {
        ...initialGateState(),
        pendingPrompt: { kind: "confirmation", confirmationId: promptConfirmationId, operation: "x", reviewVersion: 0, summary: "s" },
        operation: "ppid_submit_request",
      },
      runState: "{not-json",
      script: [],
    });
    expect(boundary.publicState).toBe("failed");
    expect(boundary.terminal).toBe(true);
    expect(boundary.events.some((event) => event.type === "error" && event.code === "SNAPSHOT_INVALID")).toBe(true);
  });

  it("maps model connection failures to OLLAMA_UNAVAILABLE without touching run state", async () => {
    class DownModel extends ScriptedModel {
      override async getResponse(): Promise<never> {
        throw new Error("fetch failed: ECONNREFUSED");
      }
    }
    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "halo", attachmentIds: [] },
      live: live(),
      conversationId: "conv-1",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      attachments: [],
      deps: { ...deps([]), model: new DownModel([]) },
    });
    expect(boundary.events.some((event) => event.type === "error" && event.code === "OLLAMA_UNAVAILABLE" && event.retryable)).toBe(true);
    expect(boundary.runState).toBeNull();
    expect(boundary.publicState).toBe("active");
  });

  it("maps an Agents SDK-wrapped knowledge dependency failure to one retryable OLLAMA error", async () => {
    const model = new ScriptedModel([
      {
        kind: "tool_call",
        tool: "knowledge_search",
        arguments: { query: "Bagaimana cara membayar pajak daerah?" },
      },
    ]);
    const dependencyError = Object.assign(new Error("DEPENDENCY_UNAVAILABLE"), {
      code: "DEPENDENCY_UNAVAILABLE",
    });

    const boundary = await runGovAgentTurn({
      gateState: null,
      runState: null,
      turn: { type: "message", text: "Pajak daerah", attachmentIds: [] },
      live: live(),
      conversationId: "conv-1",
      correlationId: "corr-1",
      signal: new AbortController().signal,
      attachments: [],
      deps: {
        ...deps([]),
        model,
        answerInformation: async () => {
          throw dependencyError;
        },
      },
    });

    const dependencyErrors = boundary.events.filter(
      (event) => event.type === "error" && event.code === "OLLAMA_UNAVAILABLE",
    );
    expect(dependencyErrors).toHaveLength(1);
    expect(dependencyErrors[0]).toMatchObject({ retryable: true });
    expect(boundary.runState).toBeNull();
  });
});

describe("runEphemeralGovAgentCase — read-only evaluation isolation", () => {
  it("filters every mutation tool and unreferenced endpoints out of the evaluation config", () => {
    const filtered = filterLiveConfigForEvaluation(live());
    expect(filtered.tools.length).toBe(0);
    expect(filtered.tools.some((tool) => tool.mutation)).toBe(false);
    expect(filtered.tools.some((tool) => !tool.available)).toBe(false);
    expect(filtered.mcpEndpoints.length).toBe(0);
  });

  it("cannot reach mutation dispatch from a filtered evaluation live config", async () => {
    const dispatch = vi.fn(async () => ({ outcome: "submitted" as const, message: "Terkirim." }));
    const submitCall = {
      kind: "tool_call" as const,
      tool: "ppid_submit_request",
      arguments: { nik: "3201234567890001" },
    };

    await expect(runEphemeralGovAgentCase({
      live: live(),
      prompt: "tolong ajukan",
      signal: new AbortController().signal,
      conversationId: "conv-eval-1",
      deps: {
        model: new ScriptedModel([submitCall, { kind: "text", text: "Selesai." }]),
        dispatch,
      },
    })).rejects.toThrow();

    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns the final assistant text and called read-only tool names from events", async () => {
    const result = await runEphemeralGovAgentCase({
      live: live(),
      prompt: "halo",
      signal: new AbortController().signal,
      conversationId: "conv-eval-2",
      deps: { model: new ScriptedModel([{ kind: "text", text: "Halo! Ada yang bisa dibantu?" }]) },
    });
    expect(result.response).toContain("Halo!");
    expect(result.toolCalls).toEqual([]);
  });

  it("surfaces SDK maxTurns exhaustion as a technical case error, not a ready result", async () => {
    await expect(runEphemeralGovAgentCase({
      live: live(),
      prompt: "cari dokumen",
      signal: new AbortController().signal,
      conversationId: "conv-eval-max",
      deps: { model: new MaxTurnsModel([]) },
    })).rejects.toThrow(EVALUATION_MAX_TURNS_EXCEEDED);
  });

  it("keeps a streamed fallback message as a ready result instead of a maxTurns technical failure", async () => {
    const result = await runEphemeralGovAgentCase({
      live: live(),
      prompt: "tolong ajukan pengajuan",
      signal: new AbortController().signal,
      conversationId: "conv-eval-fallback",
      deps: { model: new StreamedFallbackModel() },
    });
    expect(result.response).toBe("Maaf, tidak paham.");
  });
});
