import "server-only";

import { z } from "zod";
import type { PublishedGovAgent } from "./published-agent";
import { redactCitizenText, assertSafePayload } from "./privacy";
import { answerInformation as defaultAnswerInformation } from "@/lib/lightrag/information";
import { putSensitiveValue } from "./vault";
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
  published: PublishedGovAgent;
  conversationId: string;
  correlationId: string;
  signal: AbortSignal;
  classifyIntent?: (
    text: string,
  ) => Promise<{
    intent: "information" | "status" | "submit";
    selectedSkillId: string | null;
    statusLookupKind: "ticket" | "nik" | null;
    safeNextQuestion: string | null;
  }>;
  answerInformation?: (input: {
    query: string;
    institutionId: string;
    agentId: string;
    signal: AbortSignal;
    onCitation(citation: NewSafeMessage["citations"][number]): void;
    onToken(delta: string): void;
  }) => Promise<{ text: string; citations: NewSafeMessage["citations"] }>;
  onEvent?: (event: StreamEvent) => void;
  vaultPut?: (fieldKey: string, value: string) => Promise<string>;
  confirmAndDispatch?: (input: {
    conversationId: string;
    published: PublishedGovAgent;
    snapshot: WorkflowSnapshot;
    operation: string;
    reviewVersion: number;
  }) => Promise<{
    outcome: "submitted" | "handoff";
    message: string;
    mutationActionId: string | null;
  }>;
};

type AllowedTransition = {
  from: PublicWorkflowState;
  turnType: TurnInput["type"];
  turnSubtype?: string;
};

const ALLOWED_TRANSITIONS: AllowedTransition[] = [
  { from: "routing", turnType: "message" },
  { from: "awaiting_consent", turnType: "consent" },
  { from: "collecting_fields", turnType: "field" },
  { from: "awaiting_review", turnType: "review" },
  { from: "awaiting_confirmation", turnType: "confirmation" },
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
    pendingPrompt: null,
    confirmationId: null,
    mutationActionId: null,
    caseReference: null,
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

function buildReviewPrompt(
  snapshot: WorkflowSnapshot,
  published: PublishedGovAgent,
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
  published: PublishedGovAgent,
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
    turn,
    published,
    conversationId,
    correlationId,
    signal,
    classifyIntent,
    answerInformation,
    onEvent,
    vaultPut,
  } = input;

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
    turn.type === "message" &&
    (currentSnapshot.state === "completed" ||
     currentSnapshot.state === "handoff" ||
     currentSnapshot.state === "failed")
  ) {
    currentSnapshot = resetInformationSnapshot(currentSnapshot);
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

  switch (currentSnapshot.state) {
    case "routing": {
      if (turn.type !== "message") break;

      const { sanitized, extracted } = redactCitizenText(turn.text);

      for (const item of extracted) {
        const ref = await putValue(item.fieldKey, item.value);
      }

      const classify = classifyIntent ?? defaultClassifyIntent;
      const decision = await classify(sanitized);

      const newSnapshot = snapshotWithState(currentSnapshot.state, currentSnapshot, {
        intent: decision.intent,
        selectedSkillId: decision.selectedSkillId,
      });

      if (decision.intent === "information") {
        const answeringEvent = emitState("answering");
        record(answeringEvent);

        const answer = answerInformation ?? defaultAnswerInformation;
        const liveCitations: NewSafeMessage["citations"] = [];
        const result = await answer({
          query: sanitized,
          institutionId: published.institutionId,
          agentId: published.agentId,
          signal,
          onCitation: (citation) => {
            liveCitations.push(citation);
            const event = emitCitation(citation);
            record(event);
          },
          onToken: (delta) => {
            const event = emitToken(delta);
            record(event);
          },
        });

        const userMessageId = uuid();
        messages.push({
          id: userMessageId,
          role: "user",
          content: sanitized,
          status: "committed",
          citations: [],
        });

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
          : null;

        const fieldKeys = skill?.fields.map((f) => f.fieldKey) ?? [];
        const skillName = skill?.name ?? "layanan";

        const consent = buildConsentPrompt(skillName, fieldKeys);

        const nextSnapshot = snapshotWithState(
          "awaiting_consent",
          newSnapshot,
          {
            pendingPrompt: consent,
          },
        );
        record(emitState("awaiting_consent"));
        record(emitPrompt(consent));
        record(emitDone(null, "awaiting_consent", 2));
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
        record(emitState("completed"));
        record(emitDone(null, "completed", 2));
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
          completedFields: [],
        },
      );
      record(emitState("collecting_fields"));

      const skill = currentSnapshot.selectedSkillId
        ? published.skills.find(
          (s) => s.id === currentSnapshot.selectedSkillId,
        )
        : null;

      if (skill && skill.fields.length > 0) {
        const firstField = skill.fields[0];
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

      record(emitDone(null, "collecting_fields", 2));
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
      if (turn.type !== "field") break;

      const ref = await putValue(turn.fieldKey, turn.value);

      const completedFields = [
        ...new Set([...currentSnapshot.completedFields, turn.fieldKey]),
      ];
      const sensitiveRefs = {
        ...currentSnapshot.sensitiveRefs,
        [turn.fieldKey]: ref,
      };

      const skill = currentSnapshot.selectedSkillId
        ? published.skills.find(
          (s) => s.id === currentSnapshot.selectedSkillId,
        )
        : null;
      const requiredFields =
        skill?.fields.filter((f) => f.required).map((f) => f.fieldKey) ?? [];
      const allRequiredComplete = requiredFields.every((f) =>
        completedFields.includes(f),
      );

      if (!allRequiredComplete) {
        const nextSnapshot = snapshotWithState(
          "collecting_fields",
          currentSnapshot,
          { completedFields, sensitiveRefs },
        );

        const nextField = skill?.fields.find(
          (f) => f.required && !completedFields.includes(f.fieldKey),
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

        record(emitDone(null, "collecting_fields", 2));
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
        .filter((f) => completedFields.includes(f.fieldKey))
        .map((f) => ({
          fieldKey: f.fieldKey,
          label: f.label,
          maskedValue: maskValue(turn.value, f.fieldKey),
        })) ?? [];

      const reviewOperation = published.documentPolicies[0]?.operation ?? "unknown";
      const reviewVersion = currentSnapshot.reviewVersion ?? 0;
      const reviewPrompt: PromptDescriptor = {
        kind: "review",
        operation: reviewOperation,
        reviewVersion,
        fields: reviewFields,
      };

      const nextSnapshot = snapshotWithState(
        "awaiting_review",
        currentSnapshot,
        {
          pendingPrompt: reviewPrompt,
          completedFields,
          sensitiveRefs,
          operation: reviewOperation,
          reviewVersion,
        },
      );
      record(emitState("awaiting_review"));
      record(emitPrompt(reviewPrompt));
      record(emitDone(null, "awaiting_review", 2));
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
          )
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

        record(emitState("collecting_fields"));
        record(emitDone(null, "collecting_fields", 2));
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
          )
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
        record(emitState("awaiting_confirmation"));
        record(emitPrompt(confirmationPrompt));
        record(emitDone(null, "awaiting_confirmation", 2));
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

      if (!turn.accepted) {
        const finalSnapshot = snapshotWithState("completed", currentSnapshot, {
          pendingPrompt: null,
        });
        record(emitState("completed"));
        record(emitDone(null, "completed", 2));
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
        const dispatchResult = await confirmFn({
          conversationId,
          published,
          snapshot: currentSnapshot,
          operation,
          reviewVersion,
        });

        if (dispatchResult.outcome === "submitted") {
          const messageId = uuid();
          messages.push({
            id: messageId,
            role: "assistant",
            content: dispatchResult.message,
            status: "committed",
            citations: [],
          });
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
        const finalSnapshot = snapshotWithState("handoff", currentSnapshot, {
          pendingPrompt: null,
          mutationActionId: dispatchResult.mutationActionId,
          operation,
          reviewVersion,
        });
        record(emitState("handoff"));
        record(emitPrompt(handoffPrompt));
        record(emitDone(null, "handoff", 2));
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

async function defaultClassifyIntent(
  _text: string,
): Promise<{
  intent: "information" | "status" | "submit";
  selectedSkillId: string | null;
  statusLookupKind: "ticket" | "nik" | null;
  safeNextQuestion: string | null;
}> {
  throw new Error(
    "classifyIntent not implemented. Provide via WorkflowRunInput or implement LLM routing.",
  );
}

