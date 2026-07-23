import "server-only";

import { CitizenOrchestrator, createCitizenRuntimePorts } from "@/lib/citizen-runtime";
import { aiGateway } from "@/lib/ai/gateway";
import type { RuntimeState, CitizenTurnResult } from "@/lib/runtime/types";
import type { McpConnectionSecret } from "@/lib/mcp/types";
export {
  SERVICE_TOPICS,
  createUserMessage,
  getSimulatedReply,
} from "./gov-agent-topics";
export type { ChatMessage, MessageRole, ServiceTopic, TopicId } from "./gov-agent-topics";

let orchestratorInstance: CitizenOrchestrator | undefined;

function getOrCreateOrchestrator(connectionSecret?: McpConnectionSecret, institutionId?: string): CitizenOrchestrator {
  if (!orchestratorInstance) {
    const mcpSecret = connectionSecret ?? (process.env.PPID_MCP_ENDPOINT ? {
      id: "ppid_default",
      institutionId: institutionId ?? "unknown",
      endpoint: process.env.PPID_MCP_ENDPOINT,
      referenceAdapter: true,
      authType: "none" as const,
      encryptedCredential: null,
      credentialIv: null,
      credentialTag: null,
    } : undefined);

    if (!mcpSecret) {
      throw new Error("PPID MCP connection not configured. Set PPID_MCP_ENDPOINT env var or pass connectionSecret.");
    }

    const ports = createCitizenRuntimePorts({
      ai: aiGateway,
      ppidMcpConnectionSecret: mcpSecret,
      institutionId: mcpSecret.institutionId,
    });

    orchestratorInstance = new CitizenOrchestrator(ports);
  }
  return orchestratorInstance;
}

export async function processTurn(
  message: string,
  state: RuntimeState = "discovering",
  context?: {
    ticketNumber?: string;
    nik?: string;
    collectedFields?: Record<string, unknown>;
  },
): Promise<CitizenTurnResult> {
  const orchestrator = getOrCreateOrchestrator();
  return orchestrator.processTurn(
    "ppid_agent",
    "pemkab-bojonegoro",
    state,
    message,
    context,
  );
}
