import "server-only";

import type { AiGateway } from "@/lib/ai/gateway";
import type { RuntimePorts } from "@/lib/runtime/ports";
import type { McpConnectionSecret } from "@/lib/mcp/types";
import { callMcpToolForServerParsing } from "@/lib/mcp/gateway";
import { resolveAccessPolicy } from "@/lib/runtime/access-policy";
import { retrieveKnowledge } from "@/lib/knowledge/retrieval";
import { lookupStatusEnvelopeSchema } from "@/lib/integrations/ppid/contracts";
import type { OperationAccessPolicy } from "@/lib/runtime/access-policy";

export type CitizenRuntimeDeps = {
  ai: AiGateway;
  ppidMcpConnectionSecret: McpConnectionSecret;
  institutionId: string;
};

export function createCitizenRuntimePorts(deps: CitizenRuntimeDeps): RuntimePorts {
  const store = new Map<string, unknown>();
  const accessPolicies: OperationAccessPolicy[] = [];

  return {
    loadPublishedAgent: async (agentId, _institutionId) => {
      return {
        id: agentId,
        name: "PPID Agent",
        versionId: "ver_001",
        skills: [
          { id: "status_permohonan", name: "status_permohonan" },
          { id: "informasi_ppid", name: "informasi_ppid" },
        ],
        runtimeConfig: {},
      };
    },

    generateModel: async (systemPrompt, messages) => {
      const last = messages[messages.length - 1] ?? { role: "user", content: "" };
      const result = await deps.ai.generate({
        system: systemPrompt,
        prompt: last.content,
      });
      return { role: "assistant", content: result.text };
    },

    retrieveScoped: async (query, scope) => {
      const agentScope = scope.find((s) => s.kind === "agent");
      const skillScope = scope.find((s) => s.kind === "skill");

      const { citations } = await retrieveKnowledge({
        institutionId: deps.institutionId,
        agentId: agentScope?.objectId ?? "",
        skillId: skillScope?.objectId ?? "",
        query,
      });

      return citations.map((c) => ({
        sourceId: c.sourceId,
        title: c.title,
        content: "",
        location: c.location,
      }));
    },

    resolveAccessPolicy: async (operation) => {
      return resolveAccessPolicy(accessPolicies, operation);
    },

    callTool: async (toolId, args, _context) => {
      const mcpResult = await callMcpToolForServerParsing(deps.ppidMcpConnectionSecret, toolId, args, false);

      if (mcpResult.status !== "success" || !mcpResult.result) {
        return {
          result: {
            ok: false,
            error: {
              code: "TOOL_FAILED",
              message: mcpResult.error ?? "Tool call failed",
              retryable: mcpResult.retryable,
            },
          },
          citations: [],
        };
      }

      const raw = mcpResult.result as Record<string, unknown>;
      const payload = (raw.structuredContent ?? raw) as Record<string, unknown>;

      if (toolId === "ppid.lookup_status" || toolId === "lookup_status") {
        const rawEnvelope = payload as {
          ok: boolean;
          data?: Array<Record<string, unknown>>;
          error?: { code: string; message: string; retryable: boolean };
        };

        if (!rawEnvelope.ok) {
          const parsed = lookupStatusEnvelopeSchema.parse(payload);
          if (!parsed.ok) {
            return {
              result: { ok: false, error: parsed.error },
              citations: [],
            };
          }
        }

        const sanitizedArray = (rawEnvelope.data ?? []).map((item) => {
          const { nik: _, ...rest } = item;
          return rest;
        });

        const safeEnvelope = { ok: true, data: sanitizedArray };
        const parsed = lookupStatusEnvelopeSchema.parse(safeEnvelope);

        if (!parsed.ok) {
          return {
            result: { ok: false, error: { code: "PARSE_ERROR", message: "Failed to parse lookup result", retryable: false } },
            citations: [],
          };
        }

        return {
          result: { ok: true, data: parsed.data },
          citations: [],
        };
      }

      return {
        result: payload,
        citations: [],
      };
    },

    readRuntimeStore: async <T = unknown>(key: string) => {
      const value = store.get(key);
      return (value !== undefined ? value : null) as T | null;
    },

    writeRuntimeStore: async (key, value) => {
      store.set(key, value);
    },

    requestConsent: async (_purpose, _fields) => {
      return { consentId: crypto.randomUUID() };
    },

    requestHandoff: async (_reason) => {
      // placeholder
    },

    appendEvent: async (_event) => {
      // placeholder
    },

    now: () => new Date(),

    generateId: () => crypto.randomUUID(),
  };
}
