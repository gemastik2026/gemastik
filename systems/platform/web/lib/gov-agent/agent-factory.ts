import "server-only";

import {
  Agent,
  MCPServerStreamableHttp,
  createMCPToolStaticFilter,
  type MCPServer,
  type Model,
} from "@openai/agents";
import { z } from "zod";
import { answerInformation } from "@/lib/lightrag/information";
import { registerGovAgentMcpServer } from "./runtime-cache";
import type { TurnAttachment } from "./attachments/runtime";
import { compileGovAgentInstructions } from "./agent-instructions";
import { GOV_AGENT_MODEL } from "./sdk-bootstrap";
import { buildSubmitTools } from "./skill-tools";
import type { DispatchMutationFn } from "./mutation-dispatch";
import type { StreamEvent } from "./contracts";
import type { GateState } from "./contracts";
import type { LiveGovAgent } from "./live-agent";

export type TurnEventSink = {
  emit(event: StreamEvent): void;
};

export type RunControl = {
  handoffRequested: { reason: string } | null;
  knowledgeAnswer: {
    text: string;
    citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }>;
  } | null;
  attachmentAnswer: {
    text: string;
    citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }>;
  } | null;
  mutationOutcome: "submitted" | "handoff" | null;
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
    citations: Array<{
      sourceId: string;
      title: string;
      location: Record<string, unknown>;
    }>;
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
  }) => Promise<string>;
};

export type BuiltGovConversationAgent = {
  agent: Agent;
  mcpServers: MCPServer[];
  connect(): Promise<void>;
  close(): Promise<void>;
};

function defaultMcpServerFactory(endpoint: McpEndpointConfig, allowedTools: string[]): MCPServer {
  const name = `institution-mcp-${endpoint.connectionId}`;
  registerGovAgentMcpServer(name);
  return new MCPServerStreamableHttp({
    url: endpoint.url,
    name,
    cacheToolsList: true,
    toolFilter: createMCPToolStaticFilter({ allowed: allowedTools }),
    requestInit: { headers: endpoint.headers },
  });
}

function buildTool<TParams extends z.ZodTypeAny>(opts: {
  name: string;
  description: string;
  parameters: TParams;
  execute: (args: Record<string, unknown>) => Promise<
    string | Array<string | Record<string, unknown>>
  >;
}) {
  const exec = opts.execute;
  return {
    type: "function" as const,
    name: opts.name,
    description: opts.description,
    parameters: opts.parameters,
    strict: false,
    needsApproval: (() => false) as never,
    isEnabled: () => true,
    execute: exec,
    invoke: async (_runContext: never, input: string) => {
      const parsed = JSON.parse(input);
      return exec(parsed as Record<string, unknown>);
    },
  } as never;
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
  } = input;
  const answerInfo = deps.answerInformation ?? answerInformation;

  const knowledgeSearch = buildTool({
    name: "knowledge_search",
    description:
      "Cari jawaban atas pertanyaan informasi dari sumber resmi instansi. Jawaban dan sitasi langsung ditampilkan ke warga.",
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
        return `${result.text}\n\n[Jawaban beserta sitasi sudah ditampilkan kepada warga kata demi kata. Jangan mengulanginya; cukup tutup dengan satu kalimat singkat.]`;
      } catch (error) {
        sink.emit({ version: 1, type: "tool_status", tool: "knowledge_search", status: "failed" });
        const code = error instanceof Error && error.message === "RETRIEVAL_EMPTY"
          ? "RETRIEVAL_EMPTY"
          : "OLLAMA_UNAVAILABLE";
        sink.emit({ version: 1, type: "error", code, retryable: code === "OLLAMA_UNAVAILABLE" });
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

  if (availableAttachments.length > 0) {
    const readAttachments = buildTool({
      name: "read_turn_attachments",
      description:
        "Baca isi berkas yang dilampirkan warga. Gunakan ketika warga bertanya tentang isi dokumen atau meminta penjelasan dari lampiran.",
      parameters: z.object({
        query: z.string().min(1).max(2_000),
        attachmentIds: z.array(z.string().uuid()).min(1).max(10),
      }),
      execute: async ({ query, attachmentIds }) => {
          if (deps.readAttachments) {
            const result = await deps.readAttachments({
            query: query as string,
            attachmentIds: attachmentIds as string[],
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
            if (imageOutputs.length === 0) return result.text;
            return [
              ...(result.text ? [{ type: "text", text: result.text }] : []),
              ...imageOutputs,
            ];
          }
        return "[Lampiran belum dapat dibaca saat ini.]";
      },
    });
    platformTools.push(readAttachments);

    const prepareAttachments = buildTool({
      name: "prepare_mcp_attachments",
      description:
        "Siapkan lampiran warga untuk digunakan dalam operasi layanan. Buat metadata review sebelum pengajuan. Gunakan hanya ketika warga meminta lampiran dipakai dalam pengajuan dan dokumen kebijakan memiliki field yang cocok.",
      parameters: z.object({
        operation: z.string().min(1).max(200),
        assignments: z.array(
          z.object({
            attachmentId: z.string().uuid(),
            fieldKey: z.string().min(1).max(200),
          }).strict(),
        ).min(1).max(10),
      }).strict(),
      execute: async ({ operation, assignments }) => {
        if (deps.prepareAttachments) {
          return deps.prepareAttachments({
            operation: operation as string,
            assignments: assignments as Array<{ attachmentId: string; fieldKey: string }>,
          });
        }
        return "[Lampiran belum dapat disiapkan saat ini. Minta warga mencoba lagi.]";
      },
    });
    platformTools.push(prepareAttachments);
  }

  const submitTools = buildSubmitTools(live, {
    conversationId,
    gate,
    dispatch: async (dispatchInput) => {
      const result = await deps.dispatch(dispatchInput);
      control.mutationOutcome = result.outcome;
      return result;
    },
  }).map((st) =>
    buildTool({
      name: st.name,
      description: st.description,
      parameters: st.parameters as never,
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
      .map((candidate) => candidate.runtimeName);
    return mcpServerFactory(endpoint, allowedTools);
  });

  const agent = new Agent({
    name: "gov-conversation-agent",
    instructions: compileGovAgentInstructions(live),
    model: deps.model ?? GOV_AGENT_MODEL,
    tools: [...platformTools, ...submitTools] as never,
    mcpServers,
    mcpConfig: {
      errorFunction: ((context: never, error: Error) => {
        const toolName =
          (context as { tool?: { name?: string } } | null)?.tool?.name ?? "institution-mcp";
        sink.emit({ version: 1, type: "tool_status", tool: toolName, status: "failed" });
        return `Tool ${toolName} gagal dijalankan: ${error instanceof Error ? error.message : "kesalahan tidak dikenal"}. Sampaikan ke warga bahwa layanan pendukung sedang bermasalah.`;
      }) as never,
    },
  });

  return {
    agent,
    mcpServers,
    connect: async () => {
      await Promise.all(mcpServers.map((server) => server.connect()));
    },
    close: async () => {
      await Promise.allSettled(mcpServers.map((server) => server.close()));
    },
  };
}
