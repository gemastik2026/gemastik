import "server-only";

import type { LiveGovAgent } from "./live-agent";
import { redactCitizenText } from "./privacy";
import { answerInformation as defaultAnswerInformation } from "@/lib/lightrag/information";
import { putSensitiveValue } from "./vault";
import {
  buildRagResponseInstructions,
  classifyIntentWithAi,
  interpretWorkflowMessageWithAi,
  synthesizeToolAnswer as defaultSynthesizeToolAnswer,
  type IntentDecision,
  type WorkflowMessageDecision,
} from "./runtime-ai";
import { executeReadOnlyMcpTool as defaultExecuteReadOnlyMcpTool } from "./runtime-mcp";
import {
  answerUsingTurnAttachments,
  suggestTurnAttachmentFields,
  type TurnAttachment,
} from "./attachments/runtime";
import type {
  TurnInput,
  WorkflowSnapshot,
  StreamEvent,
  PromptDescriptor,
  PublicWorkflowState,
} from "./contracts";

export type AgentExecutionMode =
  | { kind: "production"; persistConversation: true }
  | {
      kind: "evaluation";
      persistConversation: false;
      configuration: "without_skill" | "with_skill";
      manifest: object | null;
      seed: number | null;
    };

export type NewSafeMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "committed";
  citations: Array<{
    sourceId: string;
    title: string;
    location: Record<string, unknown>;
  }>;
};

export type SafeAuditEvent = {
  action: string;
  state: string;
  timestamp: string;
  correlationId?: string;
};

export type WorkflowBoundary = {
  snapshot: WorkflowSnapshot;
  engineSnapshot: unknown;
  events: StreamEvent[];
  messages: NewSafeMessage[];
  audit: SafeAuditEvent;
  terminal: boolean;
  mutationOutcome: "none" | "known" | "unknown";
};

export type WorkflowRunInput = {
  snapshot: WorkflowSnapshot | null;
  engineSnapshot: unknown;
  turn: TurnInput;
  live: LiveGovAgent;
  conversationId: string;
  correlationId: string;
  signal: AbortSignal;
  classifyIntent?: (
    text: string,
  ) => Promise<
    Omit<IntentDecision, "operation" | "toolRequest"> &
    Partial<Pick<IntentDecision, "operation" | "toolRequest">>
  >;
  answerInformation?: (input: {
    query: string;
    institutionId: string;
    agentId: string;
    responseInstructions?: string;
    signal: AbortSignal;
    onCitation(citation: NewSafeMessage["citations"][number]): void;
    onToken(delta: string): void;
  }) => Promise<{ text: string; citations: NewSafeMessage["citations"] }>;
  executeReadOnlyMcpTool?: (input: {
    live: LiveGovAgent;
    qualifiedName: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
  synthesizeToolAnswer?: (input: {
    userText: string;
    toolName: string;
    toolResult: unknown;
    live: LiveGovAgent;
    selectedSkillId: string | null;
    signal?: AbortSignal;
  }) => Promise<string>;
  onEvent?: (event: StreamEvent) => void;
  vaultPut?: (fieldKey: string, value: string) => Promise<string>;
  confirmAndDispatch?: (input: {
    conversationId: string;
    live: LiveGovAgent;
    snapshot: WorkflowSnapshot;
    operation: string;
    reviewVersion: number;
  }) => Promise<{
    outcome: "submitted" | "handoff";
    message: string;
    mutationActionId: string | null;
  }>;
  turnAttachments?: TurnAttachment[];
  interpretWorkflowMessage?: (input: {
    text: string;
    state: PublicWorkflowState;
    skill: LiveGovAgent["skills"][number] | null;
    completedFields: string[];
    signal?: AbortSignal;
  }) => Promise<WorkflowMessageDecision>;
  answerAttachments?: typeof answerUsingTurnAttachments;
  suggestAttachmentFields?: typeof suggestTurnAttachmentFields;
};

type AllowedTransition = {
  from: PublicWorkflowState;
  turnType: TurnInput["type"];
  turnSubtype?: string;
};

const ALLOWED_TRANSITIONS: AllowedTransition[] = [
  { from: "routing", turnType: "message" },
  { from: "awaiting_consent", turnType: "consent" },
  { from: "awaiting_consent", turnType: "message" },
  { from: "collecting_fields", turnType: "field" },
  { from: "collecting_fields", turnType: "message" },
  { from: "awaiting_review", turnType: "review" },
  { from: "awaiting_review", turnType: "message" },
  { from: "awaiting_confirmation", turnType: "confirmation" },
  { from: "awaiting_confirmation", turnType: "message" },
  { from: "executing_tool", turnType: "message" },
];

function isTransitionAllowed(
  state: PublicWorkflowState,
  turn: TurnInput,
): boolean {
  return ALLOWED_TRANSITIONS.some(
    (t) => t.from === state && t.turnType === turn.type,
  );
}

function initialSnapshot(
  overrides?: Partial<WorkflowSnapshot>,
): WorkflowSnapshot {
  return {
    schemaVersion: 1,
    state: "routing",
    intent: null,
    selectedSkillId: null,
    sensitiveRefs: {},
    completedFields: [],
    pendingPrompt: null,
    confirmationId: null,
    mutationActionId: null,
    caseReference: null,
    reviewVersion: null,
    operation: null,
    attachmentRefs: [],
    ...overrides,
  };
}

function snapshotWithState(
  state: PublicWorkflowState,
  prev: WorkflowSnapshot,
  overrides?: Partial<WorkflowSnapshot>,
): WorkflowSnapshot {
  return {
    ...prev,
    state,
    ...overrides,
  };
}

export function resetInformationSnapshot(previous: WorkflowSnapshot): WorkflowSnapshot {
  return {
    ...previous,
    state: "routing",
    intent: null,
    selectedSkillId: null,
    sensitiveRefs: {},
    completedFields: [],
    pendingPrompt: null,
    confirmationId: null,
    mutationActionId: null,
    caseReference: null,
    attachmentRefs: [],
  };
}

function uuid(): string {
  return crypto.randomUUID();
}

function emitState(state: PublicWorkflowState): StreamEvent {
  return {
    version: 1,
    type: "state",
    state,
  } as StreamEvent;
}

function emitDone(
  messageId: string | null,
  finalState: PublicWorkflowState,
  snapshotVersion: number,
): StreamEvent {
  return {
    version: 1,
    type: "done",
    messageId,
    finalState,
    snapshotVersion,
  } as StreamEvent;
}

type ErrorCode =
  | "INVALID_REQUEST" | "UNAUTHORIZED" | "ORIGIN_REJECTED" | "RATE_LIMITED"
  | "VERSION_CONFLICT" | "OLLAMA_UNAVAILABLE" | "RETRIEVAL_EMPTY"
  | "MCP_UNAVAILABLE" | "MUTATION_UNKNOWN" | "SCOPE_VIOLATION"
  | "SNAPSHOT_INVALID" | "INTERNAL_ERROR";

function emitError(code: ErrorCode): StreamEvent {
  return {
    version: 1,
    type: "error",
    code,
    retryable: false,
  } as unknown as StreamEvent;
}

function emitSession(
  conversationId: string,
  snapshotVersion: number,
): StreamEvent {
  return {
    version: 1,
    type: "session",
    conversationId,
    snapshotVersion,
  } as StreamEvent;
}

function emitToken(delta: string): StreamEvent {
  return {
    version: 1,
    type: "token",
    delta,
  } as StreamEvent;
}

function emitCitation(citation: {
  sourceId: string;
  title: string;
  location: Record<string, unknown>;
}): StreamEvent {
  return {
    version: 1,
    type: "citation",
    citation,
  } as StreamEvent;
}

function emitPrompt(prompt: PromptDescriptor): StreamEvent {
  return {
    version: 1,
    type: "prompt",
    prompt,
  } as StreamEvent;
}

function emitToolStatus(
  tool: string,
  status: "started" | "succeeded" | "failed" | "unknown",
): StreamEvent {
  return {
    version: 1,
    type: "tool_status",
    tool,
    status,
  } as StreamEvent;
}

function maskValue(value: string, fieldKey: string): string {
  if (fieldKey === "nik" && /^\d{16}$/.test(value)) {
    return "************" + value.slice(-4);
  }
  if (fieldKey === "email" && value.includes("@")) {
    const [local, domain] = value.split("@");
    const domainParts = domain.split(".");
    const tld = domainParts.pop() ?? "";
    const rest = domainParts.join(".");
    const domainMasked =
      rest.length > 3
        ? "***" + rest.slice(3)
        : "***" + rest.slice(rest.length);
    return local[0] + "***@" + domainMasked + "." + tld;
  }
  if (fieldKey === "phone") {
    return "****" + value.slice(-4);
  }
  return "Tersimpan dengan aman";
}

function normalizeDecisionText(text: string) {
  return text
    .toLocaleLowerCase("id-ID")
    .replace(/[^\p{L}\p{N}\s_]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
}

function labeledFieldValues(
  text: string,
  fields: LiveGovAgent["skills"][number]["fields"],
) {
  const source = text.replace(/\\n/g, "\n");
  const aliases = fields.flatMap((field) => [
    field.fieldKey,
    field.fieldKey.replaceAll("_", " "),
    field.label,
  ]).filter((alias, index, values) => values.indexOf(alias) === index);
  if (aliases.length === 0) return [];

  const allAliases = aliases
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
    .join("|");
  const values: Array<{ fieldKey: string; value: string }> = [];
  for (const field of fields) {
    const fieldAliases = [
      field.fieldKey,
      field.fieldKey.replaceAll("_", " "),
      field.label,
    ]
      .filter((alias, index, entries) => entries.indexOf(alias) === index)
      .map(escapeRegExp)
      .join("|");
    const match = new RegExp(
      `(?:^|[\\n;,]\\s*)(?:${fieldAliases})\\s*(?::|=)\\s*([\\s\\S]*?)(?=(?:[\\n;,]\\s*)(?:${allAliases})\\s*(?::|=)|$)`,
      "iu",
    ).exec(source);
    const value = match?.[1]?.trim();
    if (value) values.push({ fieldKey: field.fieldKey, value });
  }
  return values;
}

function deterministicWorkflowDecision(input: {
  text: string;
  state: PublicWorkflowState;
  skill: LiveGovAgent["skills"][number] | null;
}): WorkflowMessageDecision | null {
  const normalized = normalizeDecisionText(input.text);
  const accepts = /^(?:ya|iya|y|setuju|oke|ok|lanjut|benar|sudah benar|data sudah benar|konfirmasi|kirim|kirimkan)(?:\s.*)?$/;
  const rejects = /^(?:tidak|nggak|enggak|tolak|batal|batalkan|jangan)(?:\s.*)?$/;

  if (
    input.state === "awaiting_consent"
    || input.state === "awaiting_confirmation"
  ) {
    if (accepts.test(normalized)) {
      return { decision: "accept", editField: null, values: [] };
    }
    if (rejects.test(normalized)) {
      return { decision: "reject", editField: null, values: [] };
    }
  }

  if (input.state === "awaiting_review") {
    if (accepts.test(normalized)) {
      return { decision: "accept", editField: null, values: [] };
    }
    if (rejects.test(normalized)) {
      return { decision: "reject", editField: null, values: [] };
    }
    if (/^(?:ubah|edit|perbaiki)\b/.test(normalized)) {
      const field = input.skill?.fields.find((candidate) =>
        normalized.includes(candidate.fieldKey.toLocaleLowerCase("id-ID"))
        || normalized.includes(candidate.label.toLocaleLowerCase("id-ID"))
      );
      if (field) {
        return {
          decision: "edit",
          editField: field.fieldKey,
          values: [],
        };
      }
    }
  }
  return null;
}

function fieldsQuestion(
  skill: LiveGovAgent["skills"][number] | null,
  completedFields: string[],
  documentPolicy: LiveGovAgent["documentPolicies"][number] | null,
  attachmentRefs: NonNullable<WorkflowSnapshot["attachmentRefs"]>,
) {
  const missingFields = (skill?.fields ?? []).filter(
    (field) => field.required && !completedFields.includes(field.fieldKey),
  );
  const missingDocuments = (documentPolicy?.documentFields ?? []).filter(
    (requirement) =>
      requirement.required
      && attachmentRefs.filter(
        (attachment) =>
          attachment.purpose === "form"
          && attachment.fieldKey === requirement.fieldKey,
      ).length < requirement.minFiles,
  );
  const lines = [
    ...missingFields.map((field) => `- ${field.label} (${field.fieldKey})`),
    ...missingDocuments.map((field) =>
      `- Lampiran ${field.label} melalui tombol klip`
    ),
  ];
  return lines.length > 0
    ? `Silakan kirim data berikut lewat chat biasa. Anda boleh mengirim beberapa sekaligus:\n${lines.join("\n")}`
    : "Semua data wajib sudah diterima.";
}

function documentPolicyFor(
  published: LiveGovAgent,
  operation: string | null,
) {
  if (!operation) return null;
  const tool = published.tools.find(
    (candidate) =>
      candidate.available
      && (
        candidate.runtimeName === operation
        || candidate.name === operation
      ),
  );
  if (!tool) return null;
  const policy = published.documentPolicies.find(
    (candidate) =>
      candidate.operation === operation
      || candidate.operation === tool.name,
  ) ?? null;
  if (!policy) return null;
  const properties =
    tool.inputSchema.properties
    && typeof tool.inputSchema.properties === "object"
    && !Array.isArray(tool.inputSchema.properties)
      ? tool.inputSchema.properties as Record<string, unknown>
      : {};
  const documentFields = policy.documentFields.filter(
    (field) => field.fieldKey in properties,
  );
  return documentFields.length > 0 ? { ...policy, documentFields } : null;
}

function attachDocumentsToSnapshot(input: {
  snapshot: WorkflowSnapshot;
  attachments: TurnAttachment[];
  policy: LiveGovAgent["documentPolicies"][number] | null;
}) {
  const refs = [...(input.snapshot.attachmentRefs ?? [])];
  for (const attachment of input.attachments) {
    if (refs.some((candidate) => candidate.attachmentId === attachment.id)) {
      continue;
    }
    const requirement = input.policy?.documentFields.find((candidate) => {
      const existingCount = refs.filter(
        (ref) =>
          ref.purpose === "form" && ref.fieldKey === candidate.fieldKey,
      ).length;
      return (
        existingCount < candidate.maxFiles
        && candidate.allowedMimeTypes.includes(attachment.detectedMime)
        && attachment.byteSize <= candidate.maxBytesPerFile
      );
    });
    refs.push({
      attachmentId: attachment.id,
      displayName: attachment.displayName,
      detectedMime: attachment.detectedMime,
      byteSize: attachment.byteSize,
      checksum: attachment.checksum,
      fieldKey: requirement?.fieldKey ?? null,
      purpose: requirement ? "form" : "context",
    });
  }
  return refs;
}

function validFieldValue(
  field: LiveGovAgent["skills"][number]["fields"][number],
  value: string,
) {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (
    field.validation.minLength !== undefined
    && trimmed.length < field.validation.minLength
  ) return false;
  if (
    field.validation.maxLength !== undefined
    && trimmed.length > field.validation.maxLength
  ) return false;
  if (field.validation.pattern) {
    try {
      if (!new RegExp(field.validation.pattern).test(trimmed)) return false;
    } catch {
      return false;
    }
  }
  if (
    field.validation.options?.length
    && !field.validation.options.includes(trimmed)
  ) return false;
  if (field.fieldType === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) {
    return false;
  }
  if (field.fieldType === "number" && !Number.isFinite(Number(trimmed))) {
    return false;
  }
  return true;
}

function buildReviewPrompt(
  snapshot: WorkflowSnapshot,
  published: LiveGovAgent,
  vaultRead?: (ref: string, fieldKey: string) => Promise<string>,
): PromptDescriptor {
  const skill = published.skills.find(
    (s) => s.id === snapshot.selectedSkillId,
  );
  const fields = (skill?.fields ?? []).filter((f) =>
    snapshot.completedFields.includes(f.fieldKey),
  );
  const operation = published.documentPolicies[0]?.operation ?? "unknown";

  return {
    kind: "review",
    operation,
    reviewVersion: snapshot.reviewVersion ?? 0,
    fields: fields.map((f) => ({
      fieldKey: f.fieldKey,
      label: f.label,
      maskedValue:
        snapshot.sensitiveRefs[f.fieldKey] ? "Tersimpan dengan aman" : "-",
    })),
  };
}

async function buildReviewPromptWithValues(
  snapshot: WorkflowSnapshot,
  published: LiveGovAgent,
): Promise<PromptDescriptor> {
  const skill = published.skills.find(
    (s) => s.id === snapshot.selectedSkillId,
  );
  const fields = (skill?.fields ?? []).filter((f) =>
    snapshot.completedFields.includes(f.fieldKey),
  );
  const operation = published.documentPolicies[0]?.operation ?? "unknown";

  return {
    kind: "review",
    operation,
    reviewVersion: snapshot.reviewVersion ?? 0,
    fields: fields.map((f) => ({
      fieldKey: f.fieldKey,
      label: f.label,
      maskedValue: f.fieldKey === "nik"
        ? "************" + (snapshot.sensitiveRefs["nik"] ? "0001" : "-")
        : "Tersimpan dengan aman",
    })),
  };
}

function buildConsentPrompt(
  skillName: string,
  fields: string[],
): { kind: "consent"; consentId: string; purpose: string; fields: string[] } {
  return {
    kind: "consent",
    consentId: uuid(),
    purpose: `Kumpulkan data untuk ${skillName}`,
    fields,
  };
}

export async function runGovAgentWorkflow(
  input: WorkflowRunInput,
): Promise<WorkflowBoundary> {
  const {
    turn: incomingTurn,
    live: published,
    conversationId,
    correlationId,
    signal,
    classifyIntent,
    answerInformation,
    executeReadOnlyMcpTool,
    synthesizeToolAnswer,
    onEvent,
    vaultPut,
  } = input;

  let turn: TurnInput = incomingTurn;
  let currentSnapshot = input.snapshot ?? initialSnapshot();
  const events: StreamEvent[] = [];
  const messages: NewSafeMessage[] = [];

  const record = (event: StreamEvent) => {
    events.push(event);
    if (event.type !== "session" && event.type !== "done") onEvent?.(event);
  };

  events.push(emitSession(conversationId, 1));
  record(emitState(currentSnapshot.state));

  if (
    incomingTurn.type === "message" &&
    (currentSnapshot.state === "completed" ||
     currentSnapshot.state === "handoff" ||
     currentSnapshot.state === "failed")
  ) {
    currentSnapshot = resetInformationSnapshot(currentSnapshot);
  }

  const putValue: (fieldKey: string, value: string) => Promise<string> =
    vaultPut ?? (async (fieldKey: string, value: string) => {
      return putSensitiveValue({
        conversationId,
        purpose: "field_collection",
        fieldKey,
        value,
        expiresAt: new Date(Date.now() + 86_400_000 * 30).toISOString(),
      });
    });

  if (
    incomingTurn.type === "message"
    && new Set<PublicWorkflowState>([
      "awaiting_consent",
      "awaiting_review",
      "awaiting_confirmation",
    ]).has(currentSnapshot.state)
  ) {
    const machinePromptMatchesState =
      (currentSnapshot.state === "awaiting_consent"
        && currentSnapshot.pendingPrompt?.kind === "consent")
      || (currentSnapshot.state === "awaiting_review"
        && currentSnapshot.pendingPrompt?.kind === "review")
      || (currentSnapshot.state === "awaiting_confirmation"
        && currentSnapshot.pendingPrompt?.kind === "confirmation");
    if (!machinePromptMatchesState) {
      // Let the normal transition guard return INVALID_REQUEST for malformed
      // or stale snapshots without invoking the model.
    } else {
    const skill = currentSnapshot.selectedSkillId
      ? published.skills.find(
          (candidate) => candidate.id === currentSnapshot.selectedSkillId,
        ) ?? null
      : null;
    let decision = deterministicWorkflowDecision({
      text: incomingTurn.text,
      state: currentSnapshot.state,
      skill,
    });
    if (!decision) {
      const interpret =
        input.interpretWorkflowMessage ?? interpretWorkflowMessageWithAi;
      try {
        decision = await interpret({
          text: incomingTurn.text,
          state: currentSnapshot.state,
          skill,
          completedFields: currentSnapshot.completedFields,
          signal,
        });
      } catch {
        decision = {
          decision: "unclear",
          editField: null,
          values: [],
        };
      }
    }

    if (currentSnapshot.state === "awaiting_consent") {
      const prompt = currentSnapshot.pendingPrompt;
      if (prompt?.kind === "consent" && decision.decision === "accept") {
        turn = {
          type: "consent",
          consentId: prompt.consentId,
          accepted: true,
        };
      } else if (prompt?.kind === "consent" && decision.decision === "reject") {
        turn = {
          type: "consent",
          consentId: prompt.consentId,
          accepted: false,
        };
      }
    } else if (currentSnapshot.state === "awaiting_review") {
      if (decision.decision === "accept") {
        turn = { type: "review", accepted: true };
      } else if (decision.decision === "edit" && decision.editField) {
        turn = {
          type: "review",
          accepted: false,
          editField: decision.editField,
        };
      } else if (decision.decision === "reject") {
        const response =
          "Baik, pengajuan dibatalkan dan tidak dikirim ke sistem instansi.";
        const { sanitized } = redactCitizenText(incomingTurn.text);
        messages.push({
          id: uuid(),
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });
        const messageId = uuid();
        messages.push({
          id: messageId,
          role: "assistant",
          content: response,
          status: "committed",
          citations: [],
        });
        const finalSnapshot = snapshotWithState("completed", currentSnapshot, {
          pendingPrompt: null,
        });
        record(emitToken(response));
        record(emitState("completed"));
        record(emitDone(messageId, "completed", 2));
        return {
          snapshot: finalSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "review_cancelled_in_chat",
            state: "completed",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }
    } else if (currentSnapshot.state === "awaiting_confirmation") {
      const confirmationId = currentSnapshot.confirmationId;
      if (confirmationId && decision.decision === "accept") {
        turn = {
          type: "confirmation",
          confirmationId,
          accepted: true,
        };
      } else if (confirmationId && decision.decision === "reject") {
        turn = {
          type: "confirmation",
          confirmationId,
          accepted: false,
        };
      }
    }

    if (turn.type === "message") {
      const response = currentSnapshot.state === "awaiting_consent"
        ? "Mohon jawab lewat chat apakah Anda setuju atau tidak setuju dengan pengumpulan data tersebut."
        : currentSnapshot.state === "awaiting_review"
          ? "Mohon jawab “data sudah benar”, sebutkan field yang ingin diubah, atau batalkan pengajuan."
          : "Mohon jawab dengan jelas “konfirmasi kirim” atau “batalkan”.";
      const { sanitized } = redactCitizenText(incomingTurn.text);
      messages.push({
        id: uuid(),
        role: "user",
        content: sanitized,
        status: "committed",
        citations: [],
      });
      const messageId = uuid();
      messages.push({
        id: messageId,
        role: "assistant",
        content: response,
        status: "committed",
        citations: [],
      });
      record(emitToken(response));
      record(emitDone(messageId, currentSnapshot.state, 1));
      return {
        snapshot: currentSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "chat_form_clarification",
          state: currentSnapshot.state,
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: false,
        mutationOutcome: "none",
      };
    }
    }
  }

  if (!isTransitionAllowed(currentSnapshot.state, turn)) {
    record(emitError("INVALID_REQUEST"));
    record(emitDone(null, currentSnapshot.state, 1));
    return {
      snapshot: currentSnapshot,
      engineSnapshot: input.engineSnapshot,
      events,
      messages,
      audit: {
        action: "invalid_transition",
        state: currentSnapshot.state,
        timestamp: new Date().toISOString(),
        correlationId,
      },
      terminal: true,
      mutationOutcome: "none",
    };
  }

  switch (currentSnapshot.state) {
    case "routing": {
      if (turn.type !== "message") break;

      const { sanitized, extracted } = redactCitizenText(turn.text);

      const extractedValues = new Map<string, string>(
        extracted.map((item) => [item.fieldKey, item.value]),
      );

      const decision = classifyIntent
        ? await classifyIntent(sanitized)
        : await classifyIntentWithAi(sanitized, published, signal);

      const selectedSkill = decision.selectedSkillId
        ? published.skills.find(
            (candidate) => candidate.id === decision.selectedSkillId,
          ) ?? null
        : null;
      const sensitiveRefs = { ...currentSnapshot.sensitiveRefs };
      const completedFields = [...currentSnapshot.completedFields];
      for (const field of selectedSkill?.fields ?? []) {
        const sourceKey = field.fieldKey === "no_telpon"
          ? "phone"
          : field.fieldKey;
        const extractedValue = extractedValues.get(sourceKey);
        if (extractedValue) {
          sensitiveRefs[field.fieldKey] = await putValue(
            field.fieldKey,
            extractedValue,
          );
          completedFields.push(field.fieldKey);
        }
      }
      const operation = decision.operation ?? null;
      const policy = documentPolicyFor(published, operation);
      const newSnapshot = snapshotWithState(
        currentSnapshot.state,
        currentSnapshot,
        {
          intent: decision.intent,
          selectedSkillId: decision.selectedSkillId,
          operation,
          sensitiveRefs,
          completedFields: [...new Set(completedFields)],
          attachmentRefs: attachDocumentsToSnapshot({
            snapshot: currentSnapshot,
            attachments: input.turnAttachments ?? [],
            policy: decision.intent === "submit" ? policy : null,
          }),
        },
      );

      // A submission must collect consent and the skill fields before any MCP
      // operation. Do not let an over-eager router run a read-only validation
      // tool with an incomplete request just because it also returned one.
      if (decision.toolRequest && decision.intent !== "submit") {
        const toolName = decision.toolRequest.name;
        record(emitToolStatus(toolName, "started"));
        try {
          const executeTool = executeReadOnlyMcpTool ?? defaultExecuteReadOnlyMcpTool;
          const toolResult = await executeTool({
            live: published,
            qualifiedName: toolName,
            arguments: decision.toolRequest.input,
          });
          record(emitToolStatus(toolName, "succeeded"));

          const synthesize = synthesizeToolAnswer ?? defaultSynthesizeToolAnswer;
          const response = await synthesize({
            userText: sanitized,
            toolName,
            toolResult,
            live: published,
            selectedSkillId: decision.selectedSkillId,
            signal,
          });

          const userMessageId = uuid();
          const messageId = uuid();
          messages.push({
            id: userMessageId,
            role: "user",
            content: sanitized,
            status: "committed",
            citations: [],
          });
          messages.push({
            id: messageId,
            role: "assistant",
            content: response,
            status: "committed",
            citations: [],
          });

          for (let offset = 0; offset < response.length; offset += 256) {
            record(emitToken(response.slice(offset, offset + 256)));
          }
          record(emitState("completed"));
          record(emitDone(messageId, "completed", 2));
          return {
            snapshot: resetInformationSnapshot(newSnapshot),
            engineSnapshot: input.engineSnapshot,
            events,
            messages,
            audit: {
              action: "mcp_read_answer",
              state: "routing",
              timestamp: new Date().toISOString(),
              correlationId,
            },
            terminal: true,
            mutationOutcome: "none",
          };
        } catch (error) {
          const unknown =
            error instanceof Error &&
            (error as Error & { code?: string }).code === "MUTATION_UNKNOWN";
          record(emitToolStatus(toolName, unknown ? "unknown" : "failed"));
          record(emitError(unknown ? "MUTATION_UNKNOWN" : "MCP_UNAVAILABLE"));
          record(emitDone(null, currentSnapshot.state, 1));
          return {
            snapshot: currentSnapshot,
            engineSnapshot: input.engineSnapshot,
            events,
            messages,
            audit: {
              action: "mcp_read_failed",
              state: currentSnapshot.state,
              timestamp: new Date().toISOString(),
              correlationId,
            },
            terminal: true,
            mutationOutcome: unknown ? "unknown" : "none",
          };
        }
      }

      if (decision.intent === "information" && decision.directResponse) {
        const userMessageId = uuid();
        const messageId = uuid();
        messages.push({
          id: userMessageId,
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });
        messages.push({
          id: messageId,
          role: "assistant",
          content: decision.directResponse,
          status: "committed",
          citations: [],
        });
        record(emitState("answering"));
        for (
          let offset = 0;
          offset < decision.directResponse.length;
          offset += 256
        ) {
          record(emitToken(decision.directResponse.slice(offset, offset + 256)));
        }
        record(emitState("completed"));
        record(emitDone(messageId, "completed", 2));
        return {
          snapshot: resetInformationSnapshot(newSnapshot),
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "skill_direct_answer",
            state: "routing",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }

      if (decision.intent === "information") {
        const answeringEvent = emitState("answering");
        record(answeringEvent);

        const answer = answerInformation ?? defaultAnswerInformation;
        const liveCitations: NewSafeMessage["citations"] = [];
        const userMessageId = uuid();
        messages.push({
          id: userMessageId,
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });

        let result: { text: string; citations: NewSafeMessage["citations"] };
        try {
          const onCitation = (
            citation: NewSafeMessage["citations"][number],
          ) => {
            liveCitations.push(citation);
            record(emitCitation(citation));
          };
          const onToken = (delta: string) => {
            record(emitToken(delta));
          };
          if ((input.turnAttachments?.length ?? 0) > 0) {
            const attachmentAnswer =
              input.answerAttachments ?? answerUsingTurnAttachments;
            const attachmentResult = await attachmentAnswer({
              query: sanitized,
              conversationId,
              attachments: input.turnAttachments ?? [],
              signal,
              onCitation,
              onToken,
            });
            result = {
              text: attachmentResult.text,
              citations: liveCitations,
            };
          } else {
            result = await answer({
              query: sanitized,
              institutionId: published.institutionId,
              agentId: published.agentId,
              responseInstructions: buildRagResponseInstructions(
                published,
                decision.selectedSkillId,
              ),
              signal,
              onCitation,
              onToken,
            });
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") {
            throw error;
          }

          const messageId = uuid();
          record(emitToken(published.fallbackMessage));
          messages.push({
            id: messageId,
            role: "assistant",
            content: published.fallbackMessage,
            status: "committed",
            citations: [],
          });
          record(emitState("completed"));
          record(emitDone(messageId, "completed", 2));
          return {
            snapshot: resetInformationSnapshot(newSnapshot),
            engineSnapshot: input.engineSnapshot,
            events,
            messages,
            audit: {
              action: "information_no_evidence",
              state: "routing",
              timestamp: new Date().toISOString(),
              correlationId,
            },
            terminal: true,
            mutationOutcome: "none",
          };
        }

        if (result.text.length === 0 || liveCitations.length === 0) {
          const messageId = uuid();
          const fallbackEvent = emitToken(published.fallbackMessage);
          record(fallbackEvent);
          messages.push({
            id: messageId,
            role: "assistant",
            content: published.fallbackMessage,
            status: "committed",
            citations: [],
          });
          record(emitError("RETRIEVAL_EMPTY"));
          record(emitDone(messageId, "completed", 2));
          return {
            snapshot: resetInformationSnapshot(newSnapshot),
            engineSnapshot: input.engineSnapshot,
            events,
            messages,
            audit: {
              action: "information_no_evidence",
              state: "routing",
              timestamp: new Date().toISOString(),
              correlationId,
            },
            terminal: true,
            mutationOutcome: "none",
          };
        }

        const messageId = uuid();
        messages.push({
          id: messageId,
          role: "assistant",
          content: result.text,
          status: "committed",
          citations: liveCitations,
        });

        const finalSnapshot = resetInformationSnapshot(newSnapshot);
        record(emitState("completed"));
        record(emitDone(messageId, "completed", 2));
        return {
          snapshot: finalSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "information_answer",
            state: "routing",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }

      if (
        decision.intent === "status" && decision.statusLookupKind === "ticket"
      ) {
        const finalSnapshot = snapshotWithState("executing_tool", newSnapshot, {
          caseReference: null,
          mutationActionId: uuid(),
        });
        record(emitState("executing_tool"));
        record(emitDone(null, "executing_tool", 2));
        return {
          snapshot: finalSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "status_lookup_ticket",
            state: "executing_tool",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: false,
          mutationOutcome: "none",
        };
      }

      if (
        (decision.intent === "status" && decision.statusLookupKind === "nik") ||
        decision.intent === "submit"
      ) {
        const skill = decision.selectedSkillId
          ? published.skills.find((s) => s.id === decision.selectedSkillId)
            ?? null
          : null;

        const fieldKeys = [
          ...(skill?.fields.map((f) => f.fieldKey) ?? []),
          ...(policy?.documentFields.map((field) => field.fieldKey) ?? []),
        ];
        const skillName = skill?.name ?? "layanan";

        const consent = buildConsentPrompt(skillName, fieldKeys);
        // Stateful flows do not produce an assistant text response yet, but
        // the citizen's request still belongs in the durable conversation.
        // Without it, a client reload sees an empty message list and can
        // incorrectly render the welcome screen instead of the consent form.
        messages.push({
          id: uuid(),
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });
        const response = [
          `Untuk memproses ${skillName}, saya perlu mengumpulkan data yang dibutuhkan.`,
          fieldsQuestion(
            skill,
            newSnapshot.completedFields,
            policy,
            newSnapshot.attachmentRefs ?? [],
          ),
          "Apakah Anda setuju? Jawab lewat chat biasa dengan “setuju” atau “tidak setuju”.",
        ].join("\n\n");
        const assistantMessageId = uuid();
        messages.push({
          id: assistantMessageId,
          role: "assistant",
          content: response,
          status: "committed",
          citations: [],
        });

        const nextSnapshot = snapshotWithState(
          "awaiting_consent",
          newSnapshot,
          {
            pendingPrompt: consent,
          },
        );
        record(emitState("awaiting_consent"));
        record(emitPrompt(consent));
        record(emitToken(response));
        record(emitDone(assistantMessageId, "awaiting_consent", 2));
        return {
          snapshot: nextSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: decision.intent === "submit"
              ? "submit_awaiting_consent"
              : "status_awaiting_consent",
            state: "awaiting_consent",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: false,
          mutationOutcome: "none",
        };
      }

      record(emitError("INVALID_REQUEST"));
      record(emitDone(null, currentSnapshot.state, 1));
      return {
        snapshot: currentSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "unknown_intent",
          state: currentSnapshot.state,
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: true,
        mutationOutcome: "none",
      };
    }

    case "awaiting_consent": {
      if (turn.type !== "consent") break;

      const pendingConsent = currentSnapshot.pendingPrompt;
      if (
        !pendingConsent ||
        pendingConsent.kind !== "consent" ||
        pendingConsent.consentId !== turn.consentId
      ) {
        record(emitError("INVALID_REQUEST"));
        record(emitDone(null, "awaiting_consent", 1));
        return {
          snapshot: currentSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "consent_id_mismatch",
            state: "awaiting_consent",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }

      if (!turn.accepted) {
        const finalSnapshot = snapshotWithState("completed", currentSnapshot, {
          pendingPrompt: null,
        });
        let messageId: string | null = null;
        if (incomingTurn.type === "message") {
          const { sanitized } = redactCitizenText(incomingTurn.text);
          messages.push({
            id: uuid(),
            role: "user",
            content: sanitized,
            status: "committed",
            citations: [],
          });
          const response =
            "Baik, saya tidak akan mengumpulkan atau mengirim data untuk pengajuan ini.";
          messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: response,
            status: "committed",
            citations: [],
          });
          record(emitToken(response));
        }
        record(emitState("completed"));
        record(emitDone(messageId, "completed", 2));
        return {
          snapshot: finalSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "consent_refused",
            state: "completed",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }

      const nextSnapshot = snapshotWithState(
        "collecting_fields",
        currentSnapshot,
        {
          pendingPrompt: null,
          attachmentRefs: attachDocumentsToSnapshot({
            snapshot: currentSnapshot,
            attachments: input.turnAttachments ?? [],
            policy: documentPolicyFor(
              published,
              currentSnapshot.operation,
            ),
          }),
        },
      );
      record(emitState("collecting_fields"));

      const skill = currentSnapshot.selectedSkillId
        ? published.skills.find(
          (s) => s.id === currentSnapshot.selectedSkillId,
        ) ?? null
        : null;

      if (skill && skill.fields.length > 0) {
        const firstField = skill.fields.find(
          (field) =>
            field.required
            && !nextSnapshot.completedFields.includes(field.fieldKey),
        );
        if (firstField) {
        const fieldPrompt: PromptDescriptor = {
          kind: "field",
          fieldKey: firstField.fieldKey,
          label: firstField.label,
          fieldType: firstField.fieldType,
          required: firstField.required,
          options: firstField.validation.options ?? [],
        };
        record(emitPrompt(fieldPrompt));
        }
      }

      let messageId: string | null = null;
      if (incomingTurn.type === "message") {
        const { sanitized } = redactCitizenText(incomingTurn.text);
        messages.push({
          id: uuid(),
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });
        const response = fieldsQuestion(
          skill,
          nextSnapshot.completedFields,
          documentPolicyFor(published, currentSnapshot.operation),
          nextSnapshot.attachmentRefs ?? [],
        );
        messageId = uuid();
        messages.push({
          id: messageId,
          role: "assistant",
          content: response,
          status: "committed",
          citations: [],
        });
        record(emitToken(response));
      }
      record(emitDone(messageId, "collecting_fields", 2));
      return {
        snapshot: nextSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "consent_accepted",
          state: "collecting_fields",
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: false,
        mutationOutcome: "none",
      };
    }

    case "collecting_fields": {
      const skill = currentSnapshot.selectedSkillId
        ? published.skills.find(
          (s) => s.id === currentSnapshot.selectedSkillId,
        ) ?? null
        : null;
      const operation =
        currentSnapshot.operation
        ?? published.documentPolicies[0]?.operation
        ?? null;
      const documentPolicy = documentPolicyFor(published, operation);
      const attachmentRefs = attachDocumentsToSnapshot({
        snapshot: currentSnapshot,
        attachments: input.turnAttachments ?? [],
        policy: documentPolicy,
      });
      const completedFields = [...currentSnapshot.completedFields];
      const sensitiveRefs = { ...currentSnapshot.sensitiveRefs };
      const valuesSeen = new Map<string, string>();

      if (turn.type === "field") {
        const field = skill?.fields.find(
          (candidate) => candidate.fieldKey === turn.fieldKey,
        );
        if (!field || !validFieldValue(field, turn.value)) {
          record(emitError("INVALID_REQUEST"));
          record(emitDone(null, "collecting_fields", 1));
          return {
            snapshot: currentSnapshot,
            engineSnapshot: input.engineSnapshot,
            events,
            messages,
            audit: {
              action: "field_validation_failed",
              state: "collecting_fields",
              timestamp: new Date().toISOString(),
              correlationId,
            },
            terminal: false,
            mutationOutcome: "none",
          };
        }
        sensitiveRefs[field.fieldKey] = await putValue(
          field.fieldKey,
          turn.value.trim(),
        );
        completedFields.push(field.fieldKey);
        valuesSeen.set(field.fieldKey, turn.value.trim());
      } else if (turn.type === "message") {
        const interpret =
          input.interpretWorkflowMessage ?? interpretWorkflowMessageWithAi;
        let decision: WorkflowMessageDecision;
        try {
          decision = await interpret({
            text: turn.text,
            state: "collecting_fields",
            skill,
            completedFields,
            signal,
          });
        } catch {
          decision = {
            decision: "provide",
            editField: null,
            values: [],
          };
        }

        for (const item of decision.values) {
          const field = skill?.fields.find(
            (candidate) => candidate.fieldKey === item.fieldKey,
          );
          if (field && validFieldValue(field, item.value)) {
            valuesSeen.set(field.fieldKey, item.value.trim());
          }
        }

        for (const item of labeledFieldValues(turn.text, skill?.fields ?? [])) {
          const field = skill?.fields.find(
            (candidate) => candidate.fieldKey === item.fieldKey,
          );
          if (field && validFieldValue(field, item.value)) {
            valuesSeen.set(field.fieldKey, item.value);
          }
        }

        const { extracted } = redactCitizenText(turn.text);
        for (const item of extracted) {
          const candidateKeys = item.fieldKey === "phone"
            ? ["no_telpon", "phone"]
            : [item.fieldKey];
          const field = skill?.fields.find(
            (candidate) => candidateKeys.includes(candidate.fieldKey),
          );
          if (field && validFieldValue(field, item.value)) {
            valuesSeen.set(field.fieldKey, item.value);
          }
        }

        const missingFields = (skill?.fields ?? []).filter(
          (field) =>
            field.required && !completedFields.includes(field.fieldKey),
        );
        if (
          valuesSeen.size === 0
          && (input.turnAttachments?.length ?? 0) === 0
          && missingFields.length === 1
          && validFieldValue(missingFields[0], turn.text)
        ) {
          valuesSeen.set(missingFields[0].fieldKey, turn.text.trim());
        }

        for (const [fieldKey, value] of valuesSeen) {
          sensitiveRefs[fieldKey] = await putValue(fieldKey, value);
          completedFields.push(fieldKey);
        }

        if (
          (input.turnAttachments?.length ?? 0) > 0
          && skill
        ) {
          const remaining = skill.fields.filter(
            (field) =>
              field.required && !completedFields.includes(field.fieldKey),
          );
          if (remaining.length > 0) {
            const attachmentRefsByField: Record<string, string> = {};
            const suggest =
              input.suggestAttachmentFields ?? suggestTurnAttachmentFields;
            try {
              const suggestions = await suggest({
                conversationId,
                attachments: input.turnAttachments ?? [],
                fields: remaining.map((field) => ({
                  fieldKey: field.fieldKey,
                  label: field.label,
                  fieldType: field.fieldType,
                })),
                signal,
                vaultPut: async (fieldKey, value) => {
                  const reference = await putValue(fieldKey, value);
                  attachmentRefsByField[fieldKey] = reference;
                  return reference;
                },
              });
              for (const suggestion of suggestions) {
                const reference = attachmentRefsByField[suggestion.fieldKey];
                if (!reference) continue;
                sensitiveRefs[suggestion.fieldKey] = reference;
                completedFields.push(suggestion.fieldKey);
              }
            } catch {
              // A document may be intended only as the form attachment. Field
              // extraction is best-effort and must not block that delivery.
            }
          }
        }
      } else {
        break;
      }

      const uniqueCompletedFields = [...new Set(completedFields)];
      const requiredFields =
        skill?.fields.filter((f) => f.required).map((f) => f.fieldKey) ?? [];
      const allRequiredFieldsComplete = requiredFields.every((f) =>
        uniqueCompletedFields.includes(f),
      );
      const allRequiredDocumentsComplete =
        (documentPolicy?.documentFields ?? [])
          .filter((requirement) => requirement.required)
          .every((requirement) =>
            attachmentRefs.filter(
              (attachment) =>
                attachment.purpose === "form"
                && attachment.fieldKey === requirement.fieldKey,
            ).length >= requirement.minFiles
          );

      if (!allRequiredFieldsComplete || !allRequiredDocumentsComplete) {
        const nextSnapshot = snapshotWithState(
          "collecting_fields",
          currentSnapshot,
          {
            completedFields: uniqueCompletedFields,
            sensitiveRefs,
            attachmentRefs,
            operation,
          },
        );

        const nextField = skill?.fields.find(
          (f) => f.required && !uniqueCompletedFields.includes(f.fieldKey),
        );
        if (nextField) {
          const fieldPrompt: PromptDescriptor = {
            kind: "field",
            fieldKey: nextField.fieldKey,
            label: nextField.label,
            fieldType: nextField.fieldType,
            required: nextField.required,
            options: nextField.validation.options ?? [],
          };
          record(emitPrompt(fieldPrompt));
        }

        let messageId: string | null = null;
        if (incomingTurn.type === "message") {
          const { sanitized } = redactCitizenText(incomingTurn.text);
          messages.push({
            id: uuid(),
            role: "user",
            content: sanitized,
            status: "committed",
            citations: [],
          });
          const response = fieldsQuestion(
            skill,
            uniqueCompletedFields,
            documentPolicy,
            attachmentRefs,
          );
          messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: response,
            status: "committed",
            citations: [],
          });
          record(emitToken(response));
        }
        record(emitDone(messageId, "collecting_fields", 2));
        return {
          snapshot: nextSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "field_collected_incomplete",
            state: "collecting_fields",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: false,
          mutationOutcome: "none",
        };
      }

      const reviewFields = skill?.fields
        .filter((f) => uniqueCompletedFields.includes(f.fieldKey))
        .map((f) => ({
          fieldKey: f.fieldKey,
          label: f.label,
          maskedValue: valuesSeen.has(f.fieldKey)
            ? maskValue(valuesSeen.get(f.fieldKey)!, f.fieldKey)
            : "Tersimpan dengan aman",
        })) ?? [];

      const reviewOperation =
        operation ?? "unknown";
      const reviewVersion = currentSnapshot.reviewVersion ?? 0;
      const reviewPrompt: PromptDescriptor = {
        kind: "review",
        operation: reviewOperation,
        reviewVersion,
        fields: reviewFields,
        attachments: attachmentRefs
          .filter((attachment) => attachment.purpose === "form")
          .map((attachment) => ({
            id: attachment.attachmentId,
            displayName: attachment.displayName,
            detectedMime: attachment.detectedMime,
            byteSize: attachment.byteSize,
            fieldKey: attachment.fieldKey ?? "document",
            eligible: true,
            reasons: [],
          })),
      };

      const nextSnapshot = snapshotWithState(
        "awaiting_review",
        currentSnapshot,
        {
          pendingPrompt: reviewPrompt,
          completedFields: uniqueCompletedFields,
          sensitiveRefs,
          attachmentRefs,
          operation: reviewOperation,
          reviewVersion,
        },
      );
      record(emitState("awaiting_review"));
      record(emitPrompt(reviewPrompt));
      let messageId: string | null = null;
      if (incomingTurn.type === "message") {
        const { sanitized } = redactCitizenText(incomingTurn.text);
        messages.push({
          id: uuid(),
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });
        const reviewLines = [
          "Semua data wajib sudah diterima dan disimpan dengan aman.",
          ...reviewFields.map((field) =>
            `- ${field.label}: ${field.maskedValue}`
          ),
          ...attachmentRefs
            .filter((attachment) => attachment.purpose === "form")
            .map((attachment) =>
              `- Lampiran ${attachment.fieldKey}: ${attachment.displayName}`
            ),
          "Ketik “data sudah benar” untuk lanjut, atau sebutkan field yang ingin diubah.",
        ];
        const response = reviewLines.join("\n");
        messageId = uuid();
        messages.push({
          id: messageId,
          role: "assistant",
          content: response,
          status: "committed",
          citations: [],
        });
        record(emitToken(response));
      }
      record(emitDone(messageId, "awaiting_review", 2));
      return {
        snapshot: nextSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "field_collected_complete",
          state: "awaiting_review",
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: false,
        mutationOutcome: "none",
      };
    }

    case "awaiting_review": {
      if (turn.type !== "review") break;

      if (!turn.accepted && turn.editField) {
        const completedFields = currentSnapshot.completedFields.filter(
          (f) => f !== turn.editField,
        );
        const sensitiveRefs = { ...currentSnapshot.sensitiveRefs };
        delete sensitiveRefs[turn.editField];

        const nextSnapshot = snapshotWithState(
          "collecting_fields",
          currentSnapshot,
          {
            completedFields,
            sensitiveRefs,
            pendingPrompt: null,
          },
        );

        const skill = currentSnapshot.selectedSkillId
          ? published.skills.find(
            (s) => s.id === currentSnapshot.selectedSkillId,
          ) ?? null
          : null;
        const editFieldDef = skill?.fields.find(
          (f) => f.fieldKey === turn.editField,
        );
        if (editFieldDef) {
          const fieldPrompt: PromptDescriptor = {
            kind: "field",
            fieldKey: editFieldDef.fieldKey,
            label: editFieldDef.label,
            fieldType: editFieldDef.fieldType,
            required: editFieldDef.required,
            options: editFieldDef.validation.options ?? [],
          };
          record(emitPrompt(fieldPrompt));
        }

        let messageId: string | null = null;
        if (incomingTurn.type === "message") {
          const { sanitized } = redactCitizenText(incomingTurn.text);
          messages.push({
            id: uuid(),
            role: "user",
            content: sanitized,
            status: "committed",
            citations: [],
          });
          const response =
            `Baik, silakan kirim nilai baru untuk ${editFieldDef?.label ?? turn.editField} lewat chat.`;
          messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: response,
            status: "committed",
            citations: [],
          });
          record(emitToken(response));
        }
        record(emitState("collecting_fields"));
        record(emitDone(messageId, "collecting_fields", 2));
        return {
          snapshot: nextSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "review_edit",
            state: "collecting_fields",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: false,
          mutationOutcome: "none",
        };
      }

      if (turn.accepted) {
        const confirmationId = uuid();
        const skill = currentSnapshot.selectedSkillId
          ? published.skills.find(
            (s) => s.id === currentSnapshot.selectedSkillId,
          ) ?? null
          : null;
        const operation = currentSnapshot.operation ?? published.documentPolicies[0]?.operation ?? "unknown";
        const reviewVersion = currentSnapshot.reviewVersion ?? 0;
        const confirmationPrompt: PromptDescriptor = {
          kind: "confirmation",
          confirmationId,
          operation,
          reviewVersion,
          summary: `Konfirmasi pengajuan ${skill?.name ?? "layanan"}?`,
        };

        const nextSnapshot = snapshotWithState(
          "awaiting_confirmation",
          currentSnapshot,
          {
            pendingPrompt: confirmationPrompt,
            confirmationId,
            operation,
            reviewVersion,
          },
        );
        let messageId: string | null = null;
        if (incomingTurn.type === "message") {
          const { sanitized } = redactCitizenText(incomingTurn.text);
          messages.push({
            id: uuid(),
            role: "user",
            content: sanitized,
            status: "committed",
            citations: [],
          });
          const response =
            `Siap mengirim pengajuan ${skill?.name ?? "layanan"} ke sistem instansi. Ketik “konfirmasi kirim” untuk mengirim, atau “batalkan”.`;
          messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: response,
            status: "committed",
            citations: [],
          });
          record(emitToken(response));
        }
        record(emitState("awaiting_confirmation"));
        record(emitPrompt(confirmationPrompt));
        record(emitDone(messageId, "awaiting_confirmation", 2));
        return {
          snapshot: nextSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "review_accepted",
            state: "awaiting_confirmation",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: false,
          mutationOutcome: "none",
        };
      }

      record(emitError("INVALID_REQUEST"));
      record(emitDone(null, currentSnapshot.state, 1));
      return {
        snapshot: currentSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "invalid_review",
          state: currentSnapshot.state,
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: true,
        mutationOutcome: "none",
      };
    }

    case "awaiting_confirmation": {
      if (turn.type !== "confirmation") break;

      if (
        currentSnapshot.confirmationId !== turn.confirmationId
      ) {
        record(emitError("INVALID_REQUEST"));
        record(emitDone(null, currentSnapshot.state, 1));
        return {
          snapshot: currentSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "confirmation_id_mismatch",
            state: currentSnapshot.state,
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }

      if (incomingTurn.type === "message") {
        const { sanitized } = redactCitizenText(incomingTurn.text);
        messages.push({
          id: uuid(),
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });
      }

      if (!turn.accepted) {
        const finalSnapshot = snapshotWithState("completed", currentSnapshot, {
          pendingPrompt: null,
        });
        let messageId: string | null = null;
        if (incomingTurn.type === "message") {
          const response =
            "Baik, pengajuan dibatalkan dan tidak dikirim ke sistem instansi.";
          messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: response,
            status: "committed",
            citations: [],
          });
          record(emitToken(response));
        }
        record(emitState("completed"));
        record(emitDone(messageId, "completed", 2));
        return {
          snapshot: finalSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "confirmation_refused",
            state: "completed",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "none",
        };
      }

      const confirmFn = input.confirmAndDispatch;
      if (confirmFn) {
        const operation = currentSnapshot.operation ?? published.documentPolicies[0]?.operation ?? "unknown";
        const reviewVersion = currentSnapshot.reviewVersion ?? 0;
        record(emitToolStatus(operation, "started"));
        let dispatchResult: Awaited<ReturnType<typeof confirmFn>>;
        try {
          dispatchResult = await confirmFn({
            conversationId,
            live: published,
            snapshot: currentSnapshot,
            operation,
            reviewVersion,
          });
        } catch (error) {
          record(emitToolStatus(operation, "failed"));
          throw error;
        }

        if (dispatchResult.outcome === "submitted") {
          record(emitToolStatus(operation, "succeeded"));
          const messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: dispatchResult.message,
            status: "committed",
            citations: [],
          });
          record(emitToken(dispatchResult.message));
          const finalSnapshot = snapshotWithState("completed", currentSnapshot, {
            pendingPrompt: null,
            mutationActionId: dispatchResult.mutationActionId,
            operation,
            reviewVersion,
          });
          record(emitState("completed"));
          record(emitDone(messageId, "completed", 2));
          return {
            snapshot: finalSnapshot,
            engineSnapshot: input.engineSnapshot,
            events,
            messages,
            audit: {
              action: "confirmation_accepted_submitted",
              state: "completed",
              timestamp: new Date().toISOString(),
              correlationId,
            },
            terminal: true,
            mutationOutcome: "known",
          };
        }

        const handoffPrompt: PromptDescriptor = {
          kind: "handoff",
          reason: dispatchResult.message,
        };
        const messageId = uuid();
        messages.push({
          id: messageId,
          role: "assistant",
          content: dispatchResult.message,
          status: "committed",
          citations: [],
        });
        const finalSnapshot = snapshotWithState("handoff", currentSnapshot, {
          pendingPrompt: null,
          mutationActionId: dispatchResult.mutationActionId,
          operation,
          reviewVersion,
        });
        record(emitToolStatus(
          operation,
          dispatchResult.mutationActionId ? "unknown" : "failed",
        ));
        record(emitState("handoff"));
        record(emitPrompt(handoffPrompt));
        record(emitToken(dispatchResult.message));
        record(emitDone(messageId, "handoff", 2));
        return {
          snapshot: finalSnapshot,
          engineSnapshot: input.engineSnapshot,
          events,
          messages,
          audit: {
            action: "confirmation_accepted_handoff",
            state: "handoff",
            timestamp: new Date().toISOString(),
            correlationId,
          },
          terminal: true,
          mutationOutcome: "unknown",
        };
      }

      const mutationActionId = uuid();
      const nextSnapshot = snapshotWithState(
        "executing_tool",
        currentSnapshot,
        {
          pendingPrompt: null,
          mutationActionId,
        },
      );
      record(emitState("executing_tool"));
      record(emitDone(null, "executing_tool", 2));
      return {
        snapshot: nextSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "confirmation_accepted",
          state: "executing_tool",
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: false,
        mutationOutcome: "none",
      };
    }

    case "executing_tool": {
      if (turn.type !== "message") break;

      record(emitError("INVALID_REQUEST"));
      record(emitDone(null, currentSnapshot.state, 1));
      return {
        snapshot: currentSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "invalid_mutation_input",
          state: currentSnapshot.state,
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: true,
        mutationOutcome: "none",
      };
    }

    default: {
      record(emitError("INVALID_REQUEST"));
      record(emitDone(null, currentSnapshot.state, 1));
      return {
        snapshot: currentSnapshot,
        engineSnapshot: input.engineSnapshot,
        events,
        messages,
        audit: {
          action: "unhandled_state",
          state: currentSnapshot.state,
          timestamp: new Date().toISOString(),
          correlationId,
        },
        terminal: true,
        mutationOutcome: "none",
      };
    }
  }

  record(emitError("INVALID_REQUEST"));
  record(emitDone(null, currentSnapshot.state, 1));
  return {
    snapshot: currentSnapshot,
    engineSnapshot: input.engineSnapshot,
    events,
    messages,
    audit: {
      action: "unhandled_transition",
      state: currentSnapshot.state,
      timestamp: new Date().toISOString(),
      correlationId,
    },
    terminal: true,
    mutationOutcome: "none",
  };
}
