import type {
  ConversationView,
  PromptDescriptor,
  TurnInput,
} from "@/lib/gov-agent/contracts";

export type { ConversationView, PromptDescriptor, TurnInput };

export type GovAgentViewState = {
  isOpen: boolean;
  conversation: ConversationView | null;
  draftAssistant: {
    content: string;
    citations: ConversationView["messages"][number]["citations"];
  } | null;
  toolStatuses: Record<string, string>;
  status: "idle" | "creating" | "streaming" | "reloading" | "error";
  error: { code: string; retryable: boolean } | null;
};

export type ClientAttachment = {
  clientId: string;
  file: File;
  status:
    | "pending"
    | "uploading"
    | "finalizing"
    | "ready"
    | "failed"
    | "deleting";
  progress: number;
  attachmentId: string | null;
  uploadUrl: string | null;
  idempotencyKey: string;
  error: string | null;
};
