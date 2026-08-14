import "server-only";

import {
  Agent,
  MCPServerStreamableHttp,
  createMCPToolStaticFilter,
  tool as sdkTool,
  type MCPServer,
  type Model,
} from "@openai/agents";
import { z } from "zod";
import { answerInformation } from "@/lib/lightrag/information";
import { registerGovAgentMcpServer } from "./runtime-cache";
import type { TurnAttachment } from "./attachments/runtime";
import { isUnreadableAttachmentContext, UNREADABLE_ATTACHMENT_MESSAGE } from "./attachments/routing";
import {
  compileGovAgentInstructions,
  NO_EVIDENCE_FALLBACK_PROMPT,
} from "./agent-instructions";
import { GOV_AGENT_MODEL } from "./sdk-bootstrap";
import { buildSubmitTools } from "./skill-tools";
import { toGovAgentModelToolName, toGovAgentStreamToolName } from "./tool-names";
import type { DispatchMutationFn, MutationDispatchResult } from "./mutation-dispatch";
import type { Citation, GateState, StreamEvent } from "./contracts";
import type { LiveGovAgent } from "./live-agent";

export type TurnEventSink = {
  emit(event: StreamEvent): void;
};

export type RunControl = {
  handoffRequested: { reason: string } | null;
  knowledgeAnswer: {
    text: string;
    citations: Citation[];
  } | null;
  attachmentAnswer: {
    text: string;
    citations: Citation[];
  } | null;
  mutationOutcome: "submitted" | "validation_failed" | "handoff" | null;
  mutationResult: MutationDispatchResult | null;
};

export type McpEndpointConfig = LiveGovAgent["mcpEndpoints"][number];

export type AgentFactoryDeps = {
  answerInformation?: typeof answerInformation;
  dispatch: DispatchMutationFn;
  mcpServerFactory?: (endpoint: McpEndpointConfig, allowedTools: string[]) => MCPServer;
  model?: Model;
  readAttachments?: (input: {
    query: string;
    attachmentIds: string[];
  }) => Promise<{
    text: string;
    citations: Citation[];
    images?: Array<{
      attachmentId: string;
      dataUrl: string;
      mimeType: string;
    }>;
  }>;
  prepareAttachments?: (input: {
    operation: string;
    assignments: Array<{
      attachmentId: string;
      fieldKey: string;
    }>;
  }) => Promise<string | {
    message: string;
    reviewVersion?: number;
  }>;
};

export type BuiltGovConversationAgent = {
  agent: Agent;
  mcpServers: MCPServer[];
  connect(): Promise<void>;
  close(): Promise<void>;
};

function mcpUnavailableError(cause: unknown): Error & { code: "MCP_UNAVAILABLE" } {
  const error = Object.assign(new Error("MCP_UNAVAILABLE"), {
    code: "MCP_UNAVAILABLE" as const,
    cause,
  });
  error.name = "McpUnavailableError";
  return error;
}

const INFORMATION_REQUEST_PATTERN =
  /\b(apa|apakah|bagaimana|bisakah|cara|jelaskan|informasi|alur|prosedur|syarat|persyaratan|ketentuan|regulasi|kontak|alamat|jam|tarif|biaya|layanan|permohonan informasi|analisis|anggaran|terbaru)\b/i;
const INFORMATION_QUESTION_PATTERN =
  /\b(apa|apakah|bagaimana|bisakah|cara|jelaskan|syarat|persyaratan|ketentuan|alur|prosedur|regulasi|kontak|alamat|jam|tarif|biaya)\b/i;
const WORKFLOW_REQUEST_PATTERN =
  /\b(ajukan|mengajukan|daftar|kirim|submit|buat(?:kan)?|mulai pengajuan|isi formulir|proses(?:kan)?|cek status|lacak|tracking|nomor tiket)\b/i;
const STATUS_LOOKUP_REQUEST_PATTERN =
  /\b(cek\s+status|status\s+(?:permohonan|pengajuan|tiket)|lacak(?:\s+(?:status|permohonan|pengajuan))?|tracking|nomor\s+tiket)\b/i;

/**
 * Local models can answer an information question directly even when the
 * system prompt requires knowledge_search. Keep workflow and status requests
 * on the general agent path, but make the evidence-producing path explicit for
 * information questions so a response cannot silently lose its citations.
 */
export function shouldForceKnowledgeSearch(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;

  const asksForInformation = INFORMATION_REQUEST_PATTERN.test(normalized);
  const asksHowTo = INFORMATION_QUESTION_PATTERN.test(normalized)
    || /[?؟]\s*$/.test(normalized);

  // A question about how to submit is still an information request. Only
  // imperative/action-oriented workflow requests should bypass the evidence
  // path and continue to the mutation-capable agent.
  if (asksForInformation && asksHowTo) return true;
  if (WORKFLOW_REQUEST_PATTERN.test(normalized)) return false;
  return asksForInformation || /[?؟]\s*$/.test(normalized);
}

export function shouldForceStatusLookup(text: string): boolean {
  return STATUS_LOOKUP_REQUEST_PATTERN.test(text.trim());
}

function defaultMcpServerFactory(endpoint: McpEndpointConfig, allowedTools: string[]): MCPServer {
  const name = `institution-mcp-${endpoint.connectionId}`;
  registerGovAgentMcpServer(name);
  return new MCPServerStreamableHttp({
    url: endpoint.url,
    name,
    // The SDK applies the static allow-list only while resolving tools for an
    // agent run. Caching the raw MCP list here can leak mutation tools that
    // must stay behind the platform submit wrapper and approval gate.
    cacheToolsList: false,
    toolFilter: createMCPToolStaticFilter({ allowed: allowedTools }),
    requestInit: { headers: endpoint.headers },
  });
}

function isRetrievalEmpty(error: unknown): boolean {
  if (error instanceof Error && error.message === "RETRIEVAL_EMPTY") return true;
  return error !== null
    && typeof error === "object"
    && "code" in error
    && (error as { code?: unknown }).code === "RETRIEVAL_EMPTY";
}

function buildTool<TParams extends z.ZodTypeAny>(opts: {
  name: string;
  description: string;
  parameters: TParams;
  needsApproval?: boolean;
  execute: (args: Record<string, unknown>) => Promise<
    string | Array<string | Record<string, unknown>>
  >;
}) {
  return Object.assign(sdkTool({
    name: opts.name,
    description: opts.description,
    parameters: opts.parameters,
    needsApproval: opts.needsApproval ?? false,
    errorFunction: null,
    execute: opts.execute,
  } as never), { execute: opts.execute }) as never;
}

function attachmentCapabilityInstructions(availableAttachments: TurnAttachment[]): string {
  if (availableAttachments.length === 0) {
    return [
      "## KEMAMPUAN LAMPIRAN TURN INI",
      "Turn ini tidak memiliki katalog lampiran yang tersedia.",
      "Tool read_turn_attachments dan prepare_mcp_attachments tetap tersedia sebagai kemampuan defensif platform, tetapi jangan memanggilnya pada turn ini.",
      "Jangan mengarang ID lampiran atau mengklaim ada lampiran. Jika alur membutuhkan dokumen, minta warga mengunggah dokumen yang dipersyaratkan.",
    ].join("\n");
  }

  return [
    "## KATALOG LAMPIRAN TURN INI",
    `Manifest lampiran tersedia untuk turn ini (${availableAttachments.length} berkas).`,
    "Gunakan manifest server sebagai sumber kebenaran untuk memilih ID lampiran; jangan mengarang ID, nama file, status, atau izin format.",
    "Gunakan prepare_mcp_attachments hanya jika warga meminta lampiran dipakai dan field dokumen pada policy live cocok secara persis.",
  ].join("\n");
}

/**
 * Builds one SDK Agent for a single citizen turn. MCP clients connect when
 * the turn starts (connect()) and close when the turn's stream finishes
 * (close()); there is no cross-request pooling.
 */
export function buildGovConversationAgent(input: {
  live: LiveGovAgent;
  conversationId: string;
  gate: { current: GateState };
  attachments: TurnAttachment[];
  availableAttachments?: TurnAttachment[];
  signal: AbortSignal;
  sink: TurnEventSink;
  control: RunControl;
  deps: AgentFactoryDeps;
  forceKnowledgeSearch?: boolean;
  forceStatusLookup?: boolean;
}): BuiltGovConversationAgent {
  const {
    live,
    conversationId,
    gate,
    attachments,
    availableAttachments = attachments,
    signal,
    sink,
    control,
    deps,
    forceKnowledgeSearch = false,
    forceStatusLookup = false,
  } = input;
  const answerInfo = deps.answerInformation ?? answerInformation;
  const availableAttachmentById = new Map(
    availableAttachments.map((attachment) => [attachment.id, attachment]),
  );

  const knowledgeSearch = buildTool({
    name: "knowledge_search",
    description:
      "Cari jawaban atas pertanyaan informasi dari sumber resmi instansi. Jangan gunakan knowledge_search jika warga bertanya tentang isi lampiran yang tersedia; panggil read_turn_attachments dan pilih lampiran current-turn atau default_attachment_id terbaru. Jawaban dan sitasi langsung ditampilkan ke warga.",
    parameters: z.object({
      query: z.string().min(1).max(2_000),
    }),
    execute: async ({ query }) => {
      try {
        const result = await answerInfo({
          query: query as string,
          signal,
          onToken: (delta) => sink.emit({ version: 1, type: "token", delta }),
          onCitation: (citation) => sink.emit({ version: 1, type: "citation", citation } as never),
        });
        control.knowledgeAnswer = { text: result.text, citations: result.citations };
        if (result.text.trim().length === 0 && result.citations.length === 0) {
          return NO_EVIDENCE_FALLBACK_PROMPT;
        }
        return `${result.text}\n\n[Jawaban beserta sitasi sudah ditampilkan kepada warga kata demi kata. Jangan mengulanginya; cukup tutup dengan satu kalimat singkat.]`;
      } catch (error) {
        if (isRetrievalEmpty(error)) {
          control.knowledgeAnswer = { text: "", citations: [] };
          sink.emit({ version: 1, type: "tool_status", tool: "knowledge_search", status: "succeeded" });
          return NO_EVIDENCE_FALLBACK_PROMPT;
        }
        sink.emit({ version: 1, type: "tool_status", tool: "knowledge_search", status: "failed" });
        sink.emit({ version: 1, type: "error", code: "OLLAMA_UNAVAILABLE", retryable: true });
        throw error;
      }
    },
  });

  const platformTools = [knowledgeSearch];

  const requestHandoff = buildTool({
    name: "request_handoff",
    description:
      "Alihkan percakapan ke petugas manusia ketika permintaan di luar kewenangan atau warga meminta petugas.",
    parameters: z.object({
      reason: z.string().min(1).max(500),
    }),
    execute: async ({ reason }) => {
      control.handoffRequested = { reason: reason as string };
      return "Permintaan alih ke petugas manusia telah dicatat. Sampaikan ke warga bahwa percakapan akan ditindaklanjuti oleh petugas.";
    },
  });
  platformTools.push(requestHandoff);

  const attachmentOperationIds = [...new Set([
    ...live.documentPolicies.map((policy) => policy.operation),
    ...live.tools.flatMap((tool) => tool.documentPolicies.map((policy) => policy.operation)),
  ])].sort();
  const attachmentOperationGuidance = attachmentOperationIds.length > 0
    ? ` Nilai operation harus persis salah satu identifier operasi dari policy live berikut: ${attachmentOperationIds.join(", ")}. Gunakan identifier operasi tersebut, bukan nama tool submit_ yang terlihat oleh model.`
    : " Nilai operation harus persis identifier operasi yang tercantum pada policy live.";
  const readAttachments = buildTool({
    name: "read_turn_attachments",
    description:
      "Baca isi lampiran dengan contextState=ready ketika warga bertanya tentang isinya. Untuk rujukan natural seperti ‘dokumen ini’ atau pertanyaan segera setelah upload, pilih lampiran ready pada turn saat ini; jika tidak ada, pilih default_attachment_id terbaru dari manifest. Jika warga menyebut nama file atau ID, pilih yang cocok. Jangan gunakan untuk lampiran contextState=failed atau unavailable.",
    parameters: z.object({
      query: z.string().min(1).max(2_000),
      attachmentIds: z.array(z.string().uuid()).min(1).max(10),
    }),
    execute: async ({ query, attachmentIds }) => {
      const requestedIds = attachmentIds as string[];
      if (requestedIds.some((id) => !availableAttachmentById.has(id))) {
        return "[Tidak ada lampiran yang tersedia pada percakapan ini. Minta warga mengunggah lampiran yang diperlukan.]";
      }

      const unreadableIds = requestedIds.filter((id) => {
        const attachment = availableAttachmentById.get(id);
        return attachment !== undefined && isUnreadableAttachmentContext(attachment.contextState);
      });
      const readableIds = requestedIds.filter((id) => !unreadableIds.includes(id));

      if (readableIds.length === 0 && unreadableIds.length > 0) {
        return UNREADABLE_ATTACHMENT_MESSAGE;
      }

      if (deps.readAttachments) {
        const result = await deps.readAttachments({
          query: query as string,
          attachmentIds: readableIds,
        });
        control.attachmentAnswer = { text: result.text, citations: result.citations };
        for (const citation of result.citations) {
          sink.emit({ version: 1, type: "citation", citation } as never);
        }
        const imageOutputs = (result.images ?? []).map((image) => ({
          type: "image",
          image: image.dataUrl,
          detail: "auto",
        }));
        const answerText = [
          ...(unreadableIds.length > 0 ? [UNREADABLE_ATTACHMENT_MESSAGE] : []),
          result.text,
        ].filter(Boolean).join("\n\n");
        if (imageOutputs.length === 0) return answerText;
        return [
          ...(answerText ? [{ type: "text", text: answerText }] : []),
          ...imageOutputs,
        ];
      }
      return unreadableIds.length > 0
        ? UNREADABLE_ATTACHMENT_MESSAGE
        : "[Lampiran belum dapat dibaca saat ini.]";
    },
  });
  platformTools.unshift(readAttachments);

  const prepareAttachments = buildTool({
    name: "prepare_mcp_attachments",
    description:
      `Siapkan lampiran warga untuk digunakan dalam operasi layanan. Buat metadata review sebelum pengajuan.${attachmentOperationGuidance} Jika referensi skill menyediakan validator MCP, panggil validator tersebut sebelum atau segera setelah persiapan dan jangan menganggap persiapan sebagai validasi atau keberhasilan pengajuan. Gunakan hanya ketika warga meminta lampiran dipakai dalam pengajuan dan dokumen kebijakan memiliki field yang cocok.`,
    parameters: z.object({
      operation: z.string().min(1).max(200).describe(
        `Identifier operasi canonical dari policy live.${attachmentOperationGuidance}`,
      ),
      assignments: z.array(
        z.object({
          attachmentId: z.string().uuid(),
          fieldKey: z.string().min(1).max(200),
        }).strict(),
      ).min(1).max(10),
    }).strict(),
    execute: async ({ operation, assignments }) => {
      const normalizedAssignments = assignments as Array<{ attachmentId: string; fieldKey: string }>;
      if (
        availableAttachments.length === 0
        || normalizedAssignments.some(({ attachmentId }) => !availableAttachmentById.has(attachmentId))
      ) {
        return "[Lampiran belum tersedia untuk disiapkan. Minta warga mengunggah lampiran yang diperlukan terlebih dahulu.]";
      }

      if (deps.prepareAttachments) {
        const result = await deps.prepareAttachments({
          operation: operation as string,
          assignments: normalizedAssignments,
        });
        if (typeof result === "string") return result;
        if (
          typeof result.reviewVersion === "number"
          && Number.isInteger(result.reviewVersion)
          && result.reviewVersion >= 0
        ) {
          gate.current.reviewVersion = result.reviewVersion;
        }
        return result.message;
      }
      return "[Lampiran belum dapat disiapkan saat ini. Minta warga mencoba lagi.]";
    },
  });
  platformTools.push(prepareAttachments);

  const submitTools = buildSubmitTools(live, {
    conversationId,
    gate,
    dispatch: async (dispatchInput) => {
      const result = await deps.dispatch(dispatchInput);
      control.mutationOutcome = result.outcome;
      control.mutationResult = result;
      return result;
    },
  }).map((st) =>
    buildTool({
      name: st.name,
      description: st.description,
      parameters: st.parameters as never,
      needsApproval: st.needsApproval,
      execute: st.execute as never,
    }),
  );

  const mcpServerFactory = deps.mcpServerFactory ?? defaultMcpServerFactory;
  const mcpServers = live.mcpEndpoints.map((endpoint) => {
    const allowedTools = live.tools
      .filter(
        (candidate) =>
          candidate.available &&
          !candidate.mutation &&
          candidate.connectionId === endpoint.connectionId,
      )
      .map((candidate) => candidate.name);
    return mcpServerFactory(endpoint, allowedTools);
  });

  const statusTool = forceStatusLookup
    ? live.tools.find(
      (tool) =>
        tool.available
        && !tool.mutation
        && /status|lookup/i.test(`${tool.name} ${tool.description}`),
    )
    : undefined;
  const forcedToolChoice = forceKnowledgeSearch
    ? "knowledge_search"
    : statusTool
      ? toGovAgentModelToolName(statusTool.name)
      : undefined;
  const instructions = [
    compileGovAgentInstructions(live),
    attachmentCapabilityInstructions(availableAttachments),
  ].join("\n\n");
  const agentInstructions = forceKnowledgeSearch
    ? [
      instructions,
      "## ATURAN TURN SAAT INI",
      "Pertanyaan warga pada turn ini harus dijawab melalui knowledge_search.",
      "Panggil tool knowledge_search sekarang sebelum menulis teks apa pun.",
      "Jangan menjawab langsung, meminta data layanan, atau memanggil submit_* terlebih dahulu.",
      "Setelah hasil tool kembali, gunakan hasilnya dan citation apa adanya.",
    ].join("\n\n")
    : statusTool
      ? [
        instructions,
        "## ATURAN TURN SAAT INI",
        "Warga meminta cek atau lacak status permohonan.",
        `Panggil tool \`${toGovAgentModelToolName(statusTool.name)}\` sekarang sebelum menulis teks apa pun.`,
        "Gunakan nomor tiket dari pesan warga pada parameter ticket_number.",
        "Jangan menjawab dengan status tebakan atau hanya mengatakan sedang menunggu.",
      ].join("\n\n")
    : instructions;

  const agent = new Agent({
    name: "gov-conversation-agent",
    instructions: agentInstructions,
    model: deps.model ?? GOV_AGENT_MODEL,
    modelSettings: {
      temperature: 0,
      parallelToolCalls: false,
      toolChoice: forcedToolChoice ?? "auto",
    },
    tools: [...platformTools, ...submitTools] as never,
    mcpServers,
    mcpConfig: {
      errorFunction: ((context: never, error: Error) => {
        const toolName =
          (context as { tool?: { name?: string } } | null)?.tool?.name ?? "institution-mcp";
        sink.emit({ version: 1, type: "tool_status", tool: toGovAgentStreamToolName(toolName), status: "failed" });
        return `Tool ${toolName} gagal dijalankan: ${error instanceof Error ? error.message : "kesalahan tidak dikenal"}. Sampaikan ke warga bahwa layanan pendukung sedang bermasalah.`;
      }) as never,
    },
  });

  return {
    agent,
    mcpServers,
    connect: async () => {
      try {
        await Promise.all(mcpServers.map((server) => server.connect()));
      } catch (error) {
        throw mcpUnavailableError(error);
      }
    },
    close: async () => {
      await Promise.allSettled(mcpServers.map((server) => server.close()));
    },
  };
}
