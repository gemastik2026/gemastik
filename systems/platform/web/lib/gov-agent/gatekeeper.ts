import "server-only";

import type { GateState, PromptDescriptor, TurnInput } from "./contracts";
import type { LiveGovAgent } from "./live-agent";
import type { PreparedAttachment } from "./attachments/repository";
import { resolveSkillForOperation } from "./operation-skill-resolver";
import { fingerprintArguments } from "./argument-fingerprint";
import { effectiveInformationRequestDocumentRequired } from "./information-request-policy";

/** Deterministic free-chat answers, moved verbatim from the old workflow.ts. */
const AFFIRMATIVE_RE = /^(?:ya|iya|y|setuju|oke|ok|lanjut|benar|sudah benar|data sudah benar|konfirmasi|kirim|kirimkan)(?:\s.*)?$/i;
const NEGATIVE_RE = /^(?:tidak|nggak|enggak|tolak|batal|batalkan|jangan)(?:\s.*)?$/i;

/**
 * Compare JSON-shaped tool arguments by value. Persisting a snapshot through
 * JSONB may reorder object keys, but that must not look like a citizen edit to
 * the safety gate. Array order and primitive values remain significant.
 */
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => sameJsonValue(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) =>
    Object.prototype.hasOwnProperty.call(rightRecord, key)
    && sameJsonValue(leftRecord[key], rightRecord[key]),
  );
}

export type GateDecision =
  | { kind: "none" }
  | { kind: "approve-and-resume" }
  | { kind: "reject-and-resume"; message: string }
  | { kind: "prompt"; prompt: PromptDescriptor; publicState: "awaiting_consent" | "awaiting_review" | "awaiting_confirmation" }
  | { kind: "reject"; message: string }
  | { kind: "invalid-turn"; prompt: PromptDescriptor | null };

export function initialGateState(): GateState {
  return {
    schemaVersion: 1,
    checklist: {
      fieldsComplete: false,
      consentRecorded: false,
      reviewAcknowledged: false,
      confirmationAccepted: false,
    },
    pendingPrompt: null,
    consentId: null,
    confirmationId: null,
    reviewVersion: 0,
    operation: null,
    pendingArguments: null,
    validationFingerprint: null,
  };
}

export const skillForOperation = resolveSkillForOperation;

function documentFieldsFor(live: LiveGovAgent, operation: string) {
  const tool = live.tools.find(
    (candidate) =>
      candidate.available && candidate.mutation && candidate.runtimeName === operation,
  );
  const policies =
    tool && tool.documentPolicies.length > 0
      ? tool.documentPolicies
      : live.documentPolicies.filter((policy) => policy.operation === operation);
  return policies.flatMap((policy) => policy.documentFields);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function reviewValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function missingDocuments(
  live: LiveGovAgent,
  operation: string,
  linkedDocumentFieldKeys: string[],
  args: Record<string, unknown>,
): string[] {
  const missing: string[] = [];
  for (const doc of documentFieldsFor(live, operation)) {
    const required = effectiveInformationRequestDocumentRequired({
      operation,
      fieldKey: doc.fieldKey,
      staticRequired: doc.required,
      arguments: args,
    });
    if (!required) continue;
    const linked = linkedDocumentFieldKeys.filter((key) => key === doc.fieldKey).length;
    const minimum = Math.max(doc.minFiles, 1);
    if (linked < minimum) missing.push(`${doc.label} (${doc.fieldKey})`);
  }
  return missing;
}

function reviewSummary(
  live: LiveGovAgent,
  operation: string,
  args: Record<string, unknown>,
  preparedAttachments?: PreparedAttachment[],
) {
  const skill = resolveSkillForOperation(live, operation);
  const order = new Map((skill?.fields ?? []).map((field, index) => [field.fieldKey, index]));
  const labelOf = (key: string) =>
    skill?.fields.find((field) => field.fieldKey === key)?.label ?? key;
  const tool = live.tools.find((candidate) => candidate.runtimeName === operation);
  const inputProperties = asRecord(tool?.inputSchema.properties) ?? {};
  const payloadSchema = asRecord(inputProperties.payload);
  const nestedPayload = payloadSchema?.type === "object" ? asRecord(args.payload) : null;
  const businessArgs: Record<string, unknown> = nestedPayload
    ? { ...nestedPayload }
    : Object.fromEntries(
      Object.entries(args).filter(([key]) =>
        key !== "documents" && key !== "idempotency_key" && key !== "idempotencyKey",
      ),
    );
  const fields = Object.keys(businessArgs)
    .sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map((fieldKey) => ({
      fieldKey,
      label: labelOf(fieldKey),
      value: reviewValue(businessArgs[fieldKey]),
    }));
  const attachments = (preparedAttachments ?? []).map((pa) => ({
      id: pa.attachmentId,
      displayName: pa.displayName,
      detectedMime: pa.detectedMime,
      byteSize: pa.byteSize,
      fieldKey: pa.fieldKey,
      eligible: pa.lockedAt === null || pa.invalidatedAt !== null,
      reasons: [],
    }));
  return { fields, attachments };
}

function reviewConsentPrompt(
  gate: GateState,
  live: LiveGovAgent,
  operation: string,
  args: Record<string, unknown>,
  preparedAttachments?: PreparedAttachment[],
): GateDecision {
  const consentId = crypto.randomUUID();
  const summary = reviewSummary(live, operation, args, preparedAttachments);
  const prompt: PromptDescriptor = {
    kind: "review_consent",
    consentId,
    operation,
    reviewVersion: gate.reviewVersion,
    ...summary,
  };
  gate.consentId = consentId;
  gate.confirmationId = null;
  gate.pendingPrompt = prompt;
  return { kind: "prompt", prompt, publicState: "awaiting_consent" };
}

function confirmationPrompt(gate: GateState, operation: string): GateDecision {
  const confirmationId = crypto.randomUUID();
  const reviewNumber = Math.max(1, gate.reviewVersion);
  const prompt: PromptDescriptor = {
    kind: "confirmation",
    confirmationId,
    operation,
    reviewVersion: gate.reviewVersion,
    summary: `Pengajuan ${operation} (review ke-${reviewNumber}) siap dikirim ke sistem instansi.`,
  };
  gate.confirmationId = confirmationId;
  gate.pendingPrompt = prompt;
  return { kind: "prompt", prompt, publicState: "awaiting_confirmation" };
}

const CANCEL_MESSAGE =
  "Warga membatalkan pengajuan. Sampaikan dengan sopan bahwa pengajuan dibatalkan dan tidak dikirim ke sistem instansi.";

export function handleMutationInterruption(input: {
  gate: GateState;
  live: LiveGovAgent;
  operation: string;
  args: Record<string, unknown>;
  linkedDocumentFieldKeys: string[];
  preparedAttachments?: PreparedAttachment[];
  validationFingerprint?: string;
}): { gate: GateState; decision: GateDecision } {
  const {
    gate,
    live,
    operation,
    args,
    linkedDocumentFieldKeys,
    preparedAttachments,
    validationFingerprint,
  } = input;

  if (gate.operation !== null && gate.operation !== operation) {
    const fresh = initialGateState();
    gate.checklist = fresh.checklist;
    gate.consentId = null;
    gate.confirmationId = null;
    gate.reviewVersion = 0;
    gate.pendingPrompt = null;
    gate.validationFingerprint = null;
  }
  gate.operation = operation;

  const skill = resolveSkillForOperation(live, operation);
  if (!skill) {
    gate.checklist.fieldsComplete = false;
    gate.pendingArguments = null;
    return {
      gate,
      decision: {
        kind: "reject",
        message: "Pengajuan tidak dapat diproses karena layanan yang sesuai tidak tersedia.",
      },
    };
  }
  const missingDocs = missingDocuments(live, operation, linkedDocumentFieldKeys, args);
  if (missingDocs.length > 0) {
    gate.checklist.fieldsComplete = false;
    return {
      gate,
      decision: {
        kind: "reject",
        message: `Dokumen persyaratan belum dilampirkan: ${missingDocs.join(", ")}. Minta warga melengkapinya lewat percakapan, lalu panggil ulang tool ini.`,
      },
    };
  }

  const argumentsChanged = gate.pendingArguments !== null
    && !sameJsonValue(gate.pendingArguments, args);
  if (argumentsChanged) {
    gate.checklist.consentRecorded = false;
    gate.checklist.reviewAcknowledged = false;
    gate.checklist.confirmationAccepted = false;
    gate.pendingPrompt = null;
    gate.consentId = null;
    gate.confirmationId = null;
    gate.reviewVersion += 1;
    gate.validationFingerprint = null;
  }
  gate.checklist.fieldsComplete = true;
  gate.pendingArguments = args;
  if (validationFingerprint !== undefined) {
    gate.validationFingerprint = validationFingerprint;
  }

  if (preparedAttachments && preparedAttachments.length > 0) {
    gate.reviewVersion = Math.max(
      gate.reviewVersion,
      ...preparedAttachments.map((attachment) => attachment.reviewVersion),
    );
  }

  if (!gate.checklist.consentRecorded || !gate.checklist.reviewAcknowledged) {
    return { gate, decision: reviewConsentPrompt(gate, live, operation, args, preparedAttachments) };
  }

  if (!gate.checklist.confirmationAccepted) {
    // The review summary is the single consent boundary for new snapshots.
    // This branch also repairs compatible snapshots that recorded consent and
    // review but predate the single-consent flow.
    gate.checklist.confirmationAccepted = true;
    gate.pendingPrompt = null;
    return { gate, decision: { kind: "approve-and-resume" } };
  }

  return { gate, decision: { kind: "approve-and-resume" } };
}

export function transitionGate(input: {
  gate: GateState;
  live: LiveGovAgent;
  turn: TurnInput;
  preparedAttachments?: PreparedAttachment[];
}): { gate: GateState; transition: GateDecision } {
  const { gate, live, turn, preparedAttachments } = input;
  const pending = gate.pendingPrompt;

  if (turn.type === "message") {
    if (!pending) return { gate, transition: { kind: "none" } };
    const text = turn.text.trim();
    const answered: "accepted" | "rejected" | null = AFFIRMATIVE_RE.test(text)
      ? "accepted"
      : NEGATIVE_RE.test(text)
        ? "rejected"
        : null;
    if (answered === null) return { gate, transition: { kind: "none" } };
    if (pending.kind === "review_consent" || pending.kind === "consent") {
      return transitionGate({
        gate,
        live,
        turn: { type: "consent", consentId: pending.consentId, accepted: answered === "accepted" },
        preparedAttachments,
      });
    }
    if (pending.kind === "review") {
      return transitionGate({ gate, live, turn: { type: "review", accepted: answered === "accepted" } });
    }
    if (pending.kind === "confirmation") {
      return transitionGate({ gate, live, turn: { type: "confirmation", confirmationId: pending.confirmationId, accepted: answered === "accepted" } });
    }
    return { gate, transition: { kind: "none" } };
  }

  if (turn.type === "consent") {
    if (
      (pending?.kind !== "review_consent" && pending?.kind !== "consent")
      || pending.consentId !== turn.consentId
    ) {
      return { gate, transition: { kind: "invalid-turn", prompt: pending } };
    }
    gate.pendingPrompt = null;
    if (!turn.accepted) {
      return { gate, transition: { kind: "reject-and-resume", message: CANCEL_MESSAGE } };
    }
    if (pending.kind === "review_consent") {
      gate.checklist.consentRecorded = true;
      gate.checklist.reviewAcknowledged = true;
      gate.checklist.confirmationAccepted = true;
      gate.confirmationId = null;
      return { gate, transition: { kind: "approve-and-resume" } };
    }

    gate.checklist.consentRecorded = true;
    if (preparedAttachments && preparedAttachments.length > 0) {
      gate.reviewVersion = Math.max(
        gate.reviewVersion,
        ...preparedAttachments.map((attachment) => attachment.reviewVersion),
      );
    }
    return {
      gate,
      transition: reviewConsentPrompt(
        gate,
        live,
        gate.operation ?? "",
        gate.pendingArguments ?? {},
        preparedAttachments,
      ),
    };
  }

  if (turn.type === "review") {
    if (pending?.kind !== "review") {
      return { gate, transition: { kind: "invalid-turn", prompt: pending } };
    }
    gate.pendingPrompt = null;
    if (turn.accepted) {
      gate.checklist.reviewAcknowledged = true;
      return { gate, transition: confirmationPrompt(gate, gate.operation ?? "") };
    }
    if (turn.editField) {
      gate.reviewVersion += 1;
      gate.pendingArguments = null;
      return {
        gate,
        transition: {
          kind: "reject-and-resume",
          message: `Warga ingin mengubah field "${turn.editField}". Tanyakan nilai barunya lewat percakapan, lalu panggil ulang tool dengan nilai yang sudah diperbaiki.`,
        },
      };
    }
    return { gate, transition: { kind: "reject-and-resume", message: CANCEL_MESSAGE } };
  }

  if (turn.type !== "confirmation") {
    return { gate, transition: { kind: "invalid-turn", prompt: pending } };
  }
  if (pending?.kind !== "confirmation" || pending.confirmationId !== turn.confirmationId) {
    return { gate, transition: { kind: "invalid-turn", prompt: pending } };
  }
  gate.pendingPrompt = null;
  if (!turn.accepted) {
    return { gate, transition: { kind: "reject-and-resume", message: CANCEL_MESSAGE } };
  }
  gate.checklist.confirmationAccepted = true;
  return { gate, transition: { kind: "approve-and-resume" } };
}

export function assertExecutionAuthorized(
  gate: GateState,
  operation: string,
  args: Record<string, unknown>,
): void {
  const { checklist } = gate;
  const complete =
    checklist.fieldsComplete &&
    checklist.consentRecorded &&
    checklist.reviewAcknowledged &&
    checklist.confirmationAccepted;
  if (
    !complete
    || gate.operation !== operation
    || !gate.pendingArguments
    || gate.validationFingerprint === null
  ) {
    throw new Error("GATE_NOT_CLEARED");
  }
  if (!sameJsonValue(gate.pendingArguments, args)) {
    throw new Error("GATE_ARGUMENT_MISMATCH");
  }
  if (gate.validationFingerprint !== fingerprintArguments(args)) {
    throw new Error("GATE_VALIDATION_MISMATCH");
  }
}
