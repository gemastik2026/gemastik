import "server-only";

import type { AiGateway } from "@/lib/ai/gateway";
import type { AiToolDefinition } from "@/lib/ai/types";
import type { SkillValidationResult } from "@/lib/skills/types";
import {
  creatorToolNameSchema,
  type CreatorRunRequest,
  type CreatorToolName,
} from "./contracts";
import type { CreatorWorkspaceSnapshot } from "./workspace-contracts";
import { buildCreatorModelMessages } from "./prompt";
import type { PinnedCreatorWorkflow } from "./workflow";

export type CreatorModelTurn = {
  assistantContent: string;
  toolCalls: Array<{ name: CreatorToolName; arguments: unknown }>;
  usage: { promptTokens: number; completionTokens: number };
};

export type CreatorModelPort = {
  decide(input: {
    request: CreatorRunRequest;
    workflow: PinnedCreatorWorkflow;
    snapshot: CreatorWorkspaceSnapshot;
    validation: SkillValidationResult | null;
    tools: AiToolDefinition[];
    signal: AbortSignal;
  }): Promise<CreatorModelTurn>;
};

export class CreatorModelError extends Error {
  constructor(
    message: string,
    readonly code: "CREATOR_TOOL_NAME_INVALID",
  ) {
    super(message);
    this.name = "CreatorModelError";
  }
}

export function createCreatorModel(aiGateway: AiGateway): CreatorModelPort {
  return {
    async decide({ request, workflow, snapshot, validation, tools, signal }) {
      const messages = buildCreatorModelMessages({
        sessionId: request.sessionId,
        workflowInstructions: workflow.instructions,
        mode: request.mode,
        transcript: request.transcript,
        context: request.context,
        snapshot,
        validation,
        testCases: request.testCases,
        evaluationResults: request.evaluationResults,
        boundaryInstruction: request.boundaryInstruction,
      });

      const result = await aiGateway.toolTurn({ messages, tools, signal });

      const toolCalls = result.toolCalls.map((call) => {
        const parsed = creatorToolNameSchema.safeParse(call.name);
        if (!parsed.success) {
          throw new CreatorModelError(
            "Model meminta tool di luar skema Creator",
            "CREATOR_TOOL_NAME_INVALID",
          );
        }
        return { name: parsed.data, arguments: call.arguments };
      });

      return {
        assistantContent: result.content,
        toolCalls,
        usage: {
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
        },
      };
    },
  };
}
