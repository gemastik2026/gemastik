import type { ConversationView, PromptDescriptor } from "@/lib/gov-agent/contracts";

export type GovAgentClientState = {
  conversation: ConversationView | null;
  draftAssistant: {
    content: string;
    citations: ConversationView["messages"][number]["citations"];
  } | null;
  toolStatuses: Record<string, string>;
  status: "idle" | "creating" | "streaming" | "reloading" | "error";
  error: { code: string; retryable: boolean } | null;
};

export type ClientAction =
  | { type: "connected"; conversation: ConversationView }
  | { type: "conversation_loaded"; conversation: ConversationView }
  | { type: "session_started" }
  | { type: "state_changed"; state: string }
  | { type: "token"; delta: string }
  | { type: "citation"; sourceId: string; title: string; location: Record<string, unknown> }
  | { type: "prompt"; prompt: PromptDescriptor }
  | { type: "tool_status"; tool: string; status: string }
  | { type: "error"; code: string; retryable: boolean }
  | { type: "done"; messageId: string | null; snapshotVersion: number }
  | { type: "message_sent"; text: string }
  | { type: "field_sent"; label: string }
  | { type: "consent_sent"; accepted: boolean }
  | { type: "review_sent"; accepted: boolean }
  | { type: "confirm_sent"; accepted: boolean };

export function govAgentReducer(
  state: GovAgentClientState,
  action: ClientAction,
): GovAgentClientState {
  switch (action.type) {
    case "connected":
    case "conversation_loaded":
      return {
        ...state,
        conversation: action.conversation,
        status: "idle",
        error: null,
      };

    case "session_started":
      return {
        ...state,
        draftAssistant: null,
        toolStatuses: {},
        status: "streaming",
        error: null,
      };

    case "state_changed":
      return state;

    case "token":
      return {
        ...state,
        draftAssistant: {
          content: (state.draftAssistant?.content ?? "") + action.delta,
          citations: state.draftAssistant?.citations ?? [],
        },
      };

    case "citation":
      return {
        ...state,
        draftAssistant: {
          content: state.draftAssistant?.content ?? "",
          citations: [
            ...(state.draftAssistant?.citations ?? []),
            {
              sourceId: action.sourceId,
              title: action.title,
              location: action.location as Record<
                string,
                string | number | boolean | null
              >,
            },
          ],
        },
      };

    case "prompt":
      return state.conversation
        ? {
            ...state,
            conversation: { ...state.conversation, prompt: action.prompt },
          }
        : state;

    case "tool_status":
      return {
        ...state,
        toolStatuses: {
          ...state.toolStatuses,
          [action.tool]: action.status,
        },
      };

    case "error":
      return {
        ...state,
        status: "error",
        error: { code: action.code, retryable: action.retryable },
      };

    case "done":
      return {
        ...state,
        status: "idle",
        draftAssistant: null,
        conversation:
          state.conversation && action.messageId && state.draftAssistant
            ? {
                ...state.conversation,
                version: action.snapshotVersion,
                messages: [
                  ...state.conversation.messages,
                  {
                    id: action.messageId,
                    role: "assistant" as const,
                    content: state.draftAssistant.content,
                    status: "committed" as const,
                    citations: state.draftAssistant
                      .citations as ConversationView["messages"][number]["citations"],
                  },
                ],
                prompt: null,
              }
            : state.conversation
              ? {
                  ...state.conversation,
                  version: action.snapshotVersion,
                  prompt: null,
                }
              : null,
      };

    case "message_sent":
      return state.conversation
        ? {
            ...state,
            status: "streaming",
            conversation: {
              ...state.conversation,
              messages: [
                ...state.conversation.messages,
                {
                  id: crypto.randomUUID(),
                  role: "user" as const,
                  content: action.text,
                  status: "committed" as const,
                  citations: [],
                },
              ],
            },
          }
        : state;

    case "field_sent":
    case "consent_sent":
    case "review_sent":
    case "confirm_sent":
      return { ...state, status: "streaming" };

    default:
      return state;
  }
}
