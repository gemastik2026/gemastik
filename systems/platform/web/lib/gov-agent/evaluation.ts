import "server-only";

import type { StreamEvent, TurnInput } from "./contracts";
import { runGovAgentTurn, type TurnRunnerDeps } from "./turn-runner";
import { seededConversationSession } from "./conversation-session";
import type { LiveGovAgent } from "./live-agent";

/** Defense-in-depth dispatch guard: mutation tools are filtered before any turn. */
export const EVALUATION_MUTATION_DENIED = "EVALUATION_MUTATION_DENIED" as const;

export class EvaluationMutationDeniedError extends Error {
  constructor(readonly code: typeof EVALUATION_MUTATION_DENIED) {
    super(code);
    this.name = "EvaluationMutationDeniedError";
  }
}

export type EphemeralGovAgentCaseResult = {
  response: string;
  toolCalls: string[];
};

/**
 * Surfaces when the per-citizen-turn SDK maxTurns (or a model refusal) caused
 * the turn runner to substitute the fallback message instead of a real answer.
 * The turn runner emits no distinct event or marker for these guards, so the
 * only observable is an un-streamed fallback message; see
 * {@link runEphemeralGovAgentCase}.
 */
export const EVALUATION_MAX_TURNS_EXCEEDED = "CREATOR_EVALUATOR_MAX_TURNS_EXCEEDED" as const;

export class EvaluationMaxTurnsExceededError extends Error {
  constructor(readonly code: typeof EVALUATION_MAX_TURNS_EXCEEDED) {
    super(code);
    this.name = "EvaluationMaxTurnsExceededError";
  }
}

/**
 * Returns an isolated read-only clone of a LiveGovAgent: only available,
 * non-mutation tools remain and only the endpoints those tools reference are
 * kept. The returned object never shares references with the input.
 */
export function filterLiveConfigForEvaluation(live: LiveGovAgent): LiveGovAgent {
  const clone = structuredClone(live);
  const tools = clone.tools.filter((tool) => tool.available && !tool.mutation);
  const retainedConnectionIds = new Set(tools.map((tool) => tool.connectionId));
  return {
    ...clone,
    tools,
    mcpEndpoints: clone.mcpEndpoints.filter((endpoint) =>
      retainedConnectionIds.has(endpoint.connectionId),
    ),
  };
}

function noopAttachments() {
  return {
    listLinkedFormAttachments: async () => [] as Array<{ attachmentId: string; fieldKey: string }>,
    listPreparedAttachments: async () => [],
    lockAttachmentReview: async () => {},
    invalidateAttachmentReview: async () => {},
    readAttachments: async () => ({ text: "", citations: [] }),
    prepareAttachments: async () => "",
    loadHistory: async () => [],
  };
}

function toolCallsFromEvents(events: StreamEvent[]): string[] {
  const calls: string[] = [];
  for (const event of events) {
    if (event.type === "tool_status" && event.status === "started") {
      calls.push(event.tool);
    }
  }
  return calls;
}

/**
 * Runs one ephemeral behavioral case against an isolated, read-only
 * configuration. Nothing is persisted: a fresh in-memory session is seeded for
 * the call, there is no persistence callback, and the mutation dispatch is a
 * hard denial that can never be reached because mutation tools are filtered.
 */
export async function runEphemeralGovAgentCase(input: {
  live: LiveGovAgent;
  prompt: string;
  signal: AbortSignal;
  conversationId: string;
  deps?: Partial<TurnRunnerDeps>;
}): Promise<EphemeralGovAgentCaseResult> {
  const { prompt, signal, conversationId } = input;
  const live = filterLiveConfigForEvaluation(input.live);
  const provided = input.deps ?? {};

  const boundary = await runGovAgentTurn({
    gateState: null,
    runState: null,
    turn: { type: "message", text: prompt, attachmentIds: [] } satisfies TurnInput,
    live,
    conversationId,
    correlationId: `evaluation-${conversationId}`,
    signal,
    attachments: [],
    deps: {
      model: provided.model,
      session: seededConversationSession(conversationId, []),
      dispatch: provided.dispatch ?? (() => {
        throw new EvaluationMutationDeniedError(EVALUATION_MUTATION_DENIED);
      }),
      answerInformation: provided.answerInformation,
      mcpServerFactory: provided.mcpServerFactory,
      ...noopAttachments(),
    },
  });

  const assistantMessages = boundary.messages.filter((message) => message.role === "assistant");
  const response = assistantMessages[assistantMessages.length - 1]?.content ?? "";
  // The `live.fallbackMessage.length > 0` guard is deliberate: an empty
  // fallback message cannot act as a marker, so this detection skips to avoid
  // false positives on genuine empty answers. Do not "fix" it into a match on
  // "" — that would misclassify real empty answers as technical errors.
  if (
    live.fallbackMessage.length > 0
    && response === live.fallbackMessage
    && !boundary.events.some((event) => event.type === "token")
  ) {
    // The per-citizen-turn SDK maxTurns guard (and the model-refusal guard)
    // are operational limits, not behavior. The turn runner turns both into a
    // programmatic fallback message with no token stream, so a non-streamed
    // fallback response is indistinguishable from a real answer only by this
    // marker. Surface it as a technical case error, never as a ready result.
    throw new EvaluationMaxTurnsExceededError(EVALUATION_MAX_TURNS_EXCEEDED);
  }
  return { response, toolCalls: toolCallsFromEvents(boundary.events) };
}
