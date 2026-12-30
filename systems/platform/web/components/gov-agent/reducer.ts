import type {
  Citation,
  ConversationAttachmentSummary,
  ConversationMessage,
  ConversationView,
  PromptDescriptor,
  ServiceOfferMessage,
} from "@/lib/gov-agent/contracts";
import type { PendingTurn } from "@/lib/gov-agent/errors";
import type { ClientAttachment } from "./types";

type ServiceOfferActivityState = "processing" | "checking" | "check_failed";

export const INITIAL_STATE: GovAgentClientState = {
  conversation: null,
  draftAssistant: null,
  toolStatuses: {},
  status: "idle",
  error: null,
  lastPendingTurn: null,
  attachments: [],
  formFocus: null,
  offerActivity: {},
};

export type AssistantDraftPhase = "streaming" | "interrupted" | "stopped";

export type GovAgentClientState = {
  conversation: ConversationView | null;
  draftAssistant: {
    renderId: string;
    content: string;
    citations: Citation[];
    phase: AssistantDraftPhase;
  } | null;
  toolStatuses: Record<string, string>;
  status: "idle" | "creating" | "streaming" | "reloading" | "error";
  error: { code: string; retryable: boolean } | null;
  lastPendingTurn: PendingTurn | null;
  attachments: ClientAttachment[];
  formFocus: { fieldKey: string; label: string } | null;
  offerActivity: Record<string, ServiceOfferActivityState>;
};

export type ClientAction =
  | { type: "connected"; conversation: ConversationView }
  | { type: "conversation_loaded"; conversation: ConversationView }
  | { type: "session_started" }
  | { type: "state_changed"; state: string }
  | { type: "token"; delta: string }
  | ({ type: "citation" } & Citation)
  | { type: "prompt"; prompt: PromptDescriptor }
  | { type: "tool_status"; tool: string; status: string }
  | { type: "error"; code: string; retryable: boolean }
  | { type: "stream_interrupted"; code?: string | undefined }
  | { type: "stream_stopped" }
  | {
      type: "done";
      messageId: string | null;
      snapshotVersion: number;
      finalState: ConversationView["state"];
    }
  | {
      type: "message_sent";
      text: string;
      attachments: ConversationAttachmentSummary[];
    }
  | { type: "consent_sent"; accepted: boolean }
  | { type: "review_sent"; accepted: boolean }
  | { type: "confirm_sent"; accepted: boolean }
  | { type: "cancel_sent" }
  | { type: "offer_decision_started"; offerId: string; accepted: boolean }
  | { type: "offer_checking"; offerId: string }
  | { type: "offer_check_failed"; offerId: string }
  | { type: "pending_turn_stored"; pending: PendingTurn }
  | { type: "pending_turn_cleared" }
  | { type: "reloading" }
  | { type: "reset" }
  | { type: "attachment_added"; attachment: ClientAttachment }
  | { type: "attachment_upload_progress"; clientId: string; progress: number }
  | {
      type: "attachment_uploaded";
      clientId: string;
      attachmentId: string;
      uploadUrl: string;
    }
  | { type: "attachment_finalized"; clientId: string }
  | { type: "attachment_failed"; clientId: string; error: string }
  | { type: "attachment_removed"; clientId: string }
  | { type: "attachment_retrying"; clientId: string }
  | {
      type: "attachment_context_updated";
      clientId: string;
      contextStatus: string;
    }
  | { type: "form_focus"; fieldKey: string; label: string }
  | { type: "form_focus_clear" };

function isServiceOfferMessage(message: ConversationMessage): message is ServiceOfferMessage {
  return "kind" in message;
}

function isContextStatus(value: string): value is ClientAttachment["contextStatus"] {
  return value === "pending" || value === "ready" || value === "failed" || value === "unavailable";
}

function mergeServiceOfferPrompt(
  messages: ConversationMessage[],
  prompt: Extract<PromptDescriptor, { kind: "service_offer" }>,
): ConversationMessage[] {
  const index = messages.findIndex(
    (message) => isServiceOfferMessage(message) && message.id === prompt.offerId,
  );
  if (index < 0) {
    const created: ServiceOfferMessage = {
      kind: "service_offer",
      id: prompt.offerId,
      role: "assistant",
      serviceId: prompt.serviceId,
      serviceName: prompt.serviceName,
      connectionName: prompt.connectionName ?? null,
      institution: prompt.institution,
      summary: prompt.summary,
      switchingFrom: prompt.switchingFrom ?? null,
      state: "pending",
      createdAt: prompt.createdAt ?? new Date().toISOString(),
      expiresAt: prompt.expiresAt ?? "",
      decidedAt: null,
      activationFailed: false,
    };
    return [...messages, created];
  }
  const existing = messages[index];
  if (!existing || !isServiceOfferMessage(existing)) throw new Error("OFFER_MESSAGE_INVALID");
  const updated: ServiceOfferMessage = {
    ...existing,
    serviceId: prompt.serviceId,
    serviceName: prompt.serviceName,
    connectionName: prompt.connectionName ?? existing.connectionName,
    institution: prompt.institution,
    summary: prompt.summary,
    switchingFrom: prompt.switchingFrom ?? existing.switchingFrom,
    expiresAt: prompt.expiresAt ?? existing.expiresAt,
    createdAt: existing.createdAt || prompt.createdAt || "",
  };
  return messages.map((message, idx) => (idx === index ? updated : message));
}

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
        draftAssistant: null,
        toolStatuses: {},
        status: "idle",
        error: null,
        offerActivity: {},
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
          renderId: state.draftAssistant?.renderId ?? "draft",
          content: (state.draftAssistant?.content ?? "") + action.delta,
          citations: state.draftAssistant?.citations ?? [],
          phase: "streaming",
        },
      };

    case "citation":
      const citation: Citation = {
        sourceId: action.sourceId,
        title: action.title,
        location: action.location,
        ...(action.referenceId ? { referenceId: action.referenceId } : {}),
        ...(action.links ? { links: action.links } : {}),
        ...(action.images ? { images: action.images } : {}),
      };
      const existingCitations = state.draftAssistant?.citations ?? [];
      const duplicateIndex = existingCitations.findIndex(
        (entry) =>
          entry.sourceId === citation.sourceId &&
          entry.referenceId === citation.referenceId &&
          entry.title === citation.title &&
          JSON.stringify(entry.location) === JSON.stringify(citation.location),
      );
      return {
        ...state,
        draftAssistant: {
          renderId: state.draftAssistant?.renderId ?? "draft",
          content: state.draftAssistant?.content ?? "",
          citations:
            duplicateIndex >= 0
              ? existingCitations.map((entry, index) =>
                  index === duplicateIndex ? citation : entry,
                )
              : [...existingCitations, citation],
          phase: state.draftAssistant?.phase ?? "streaming",
        },
      };

    case "prompt":
      return state.conversation
        ? {
            ...state,
            conversation: {
              ...requiredValue(state.conversation),
              prompt: action.prompt,
              messages:
                action.prompt.kind === "service_offer"
                  ? mergeServiceOfferPrompt(state.conversation.messages, action.prompt)
                  : state.conversation.messages,
            },
          }
        : state;

    case "tool_status":
      return {
        ...state,
        toolStatuses: {
          ...requiredValue(state.toolStatuses),
          [action.tool]: action.status,
        },
      };

    case "error":
      return {
        ...state,
        status: "error",
        error: { code: action.code, retryable: action.retryable },
      };

    case "stream_interrupted":
      return {
        ...state,
        status: "error",
        error: { code: action.code ?? "STREAM_ERROR", retryable: true },
        draftAssistant: state.draftAssistant
          ? { ...state.draftAssistant, phase: "interrupted" }
          : null,
      };

    case "stream_stopped":
      return {
        ...state,
        status: "idle",
        error: null,
        draftAssistant: state.draftAssistant ? { ...state.draftAssistant, phase: "stopped" } : null,
      };

    case "done":
      return {
        ...state,
        status: "idle",
        draftAssistant: null,
        conversation:
          state.conversation && action.messageId && state.draftAssistant
            ? {
                ...requiredValue(state.conversation),
                version: action.snapshotVersion,
                state: action.finalState,
                messages: [
                  ...state.conversation.messages,
                  {
                    id: action.messageId,
                    role: "assistant" as const,
                    content: state.draftAssistant.content,
                    status: "committed" as const,
                    citations: state.draftAssistant.citations,
                    attachments: [],
                  },
                ],
              }
            : state.conversation
              ? {
                  ...requiredValue(state.conversation),
                  version: action.snapshotVersion,
                  state: action.finalState,
                }
              : null,
      };

    case "message_sent":
      return state.conversation
        ? {
            ...state,
            status: "streaming",
            attachments: state.attachments.filter(
              (attachment) =>
                !attachment.attachmentId ||
                !action.attachments.some(
                  (sentAttachment) => sentAttachment.id === attachment.attachmentId,
                ),
            ),
            conversation: {
              ...requiredValue(state.conversation),
              messages: [
                ...state.conversation.messages,
                {
                  id: crypto.randomUUID(),
                  role: "user" as const,
                  content: action.text,
                  status: "committed" as const,
                  citations: [],
                  attachments: action.attachments,
                },
              ],
            },
          }
        : state;

    case "consent_sent":
    case "review_sent":
    case "confirm_sent":
      return { ...state, status: "streaming" };

    case "cancel_sent":
      return {
        ...state,
        status: "streaming",
        conversation: state.conversation
          ? { ...requiredValue(state.conversation), prompt: null }
          : state.conversation,
      };

    case "offer_decision_started":
      return {
        ...state,
        offerActivity: {
          ...requiredValue(state.offerActivity),
          [action.offerId]: "processing",
        },
      };

    case "offer_checking":
      return {
        ...state,
        offerActivity: {
          ...requiredValue(state.offerActivity),
          [action.offerId]: "checking",
        },
      };

    case "offer_check_failed":
      return {
        ...state,
        offerActivity: {
          ...requiredValue(state.offerActivity),
          [action.offerId]: "check_failed",
        },
      };

    case "pending_turn_stored":
      return { ...state, lastPendingTurn: action.pending };

    case "pending_turn_cleared":
      return { ...state, lastPendingTurn: null };

    case "reloading":
      return { ...state, status: "reloading", error: null };

    case "reset":
      return { ...INITIAL_STATE };

    case "attachment_added":
      return {
        ...state,
        attachments: [...state.attachments, action.attachment],
      };

    case "attachment_upload_progress":
      return {
        ...state,
        attachments: state.attachments.map((a) =>
          a.clientId === action.clientId ? { ...a, progress: action.progress } : a,
        ),
      };

    case "attachment_uploaded":
      return {
        ...state,
        attachments: state.attachments.map((a) =>
          a.clientId === action.clientId
            ? {
                ...a,
                attachmentId: action.attachmentId,
                uploadUrl: action.uploadUrl,
                uploadStatus: "finalizing",
              }
            : a,
        ),
      };

    case "attachment_finalized":
      return {
        ...state,
        attachments: state.attachments.map((a) =>
          a.clientId === action.clientId ? { ...a, uploadStatus: "ready" } : a,
        ),
      };

    case "attachment_failed":
      return {
        ...state,
        attachments: state.attachments.map((a) =>
          a.clientId === action.clientId
            ? { ...a, uploadStatus: "failed", error: action.error }
            : a,
        ),
      };

    case "attachment_removed":
      return {
        ...state,
        attachments: state.attachments.filter((a) => a.clientId !== action.clientId),
      };

    case "attachment_retrying":
      return {
        ...state,
        attachments: state.attachments.map((a) =>
          a.clientId === action.clientId ? { ...a, uploadStatus: "finalizing", error: null } : a,
        ),
      };

    case "attachment_context_updated":
      return {
        ...state,
        attachments: state.attachments.map((a) =>
          a.clientId === action.clientId && isContextStatus(action.contextStatus)
            ? { ...a, contextStatus: action.contextStatus }
            : a,
        ),
      };

    case "form_focus":
      return {
        ...state,
        formFocus: { fieldKey: action.fieldKey, label: action.label },
      };

    case "form_focus_clear":
      return { ...state, formFocus: null };

    default:
      return state;
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
