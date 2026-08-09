import "server-only";

import type { GateState, PromptDescriptor, TurnInput } from "./contracts";
import type { LiveGovAgent } from "./live-agent";
import type { PreparedAttachment } from "./attachments/repository";
import { resolveSkillForOperation } from "./operation-skill-resolver";

/** Deterministic free-chat answers, moved verbatim from the old workflow.ts. */
const AFFIRMATIVE_RE = /^(?:ya|iya|y|setuju|oke|ok|lanjut|benar|sudah benar|data sudah benar|konfirmasi|kirim|kirimkan)(?:\s.*)?$/i;
const NEGATIVE_RE = /^(?:tidak|nggak|enggak|tolak|batal|batalkan|jangan)(?:\s.*)?$/i;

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
  };
}

type Skill = LiveGovAgent["skills"][number];
type SkillField = Skill["fields"][number];

export const skillForOperation = resolveSkillForOperation;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SELECT_ALIASES: Record<string, Record<string, string>> = {
  cara_memperoleh: {
    membaca: "melihat_membaca",
    melihat: "melihat_membaca",
    lihat: "melihat_membaca",
    mendengar: "mendengarkan",
    salin: "salinan",
  },
  cara_mendapatkan_salinan: {
    surat: "pos",
    "ambil langsung": "ambil_langsung",
    "diambil langsung": "ambil_langsung",
  },
};

function normalizedChoice(value: string): string {
  return value.trim().toLowerCase().replace(/[\s/-]+/g, "_");
}

export function selectValueVariants(fieldKey: string, options: string[]): string[] {
  const variants = new Set(options);
  for (const option of options) variants.add(option.replaceAll("_", " "));
  for (const [alias, target] of Object.entries(SELECT_ALIASES[fieldKey] ?? {})) {
    if (options.includes(target)) variants.add(alias);
  }
  return [...variants];
}

export function normalizeSelectValue(fieldKey: string, value: string, options: string[]): string {
  const normalized = normalizedChoice(value);
  const canonical = options.find((option) => normalizedChoice(option) === normalized);
  if (canonical) return canonical;
  const aliases = SELECT_ALIASES[fieldKey] ?? {};
  const target = Object.entries(aliases).find(([alias, targetValue]) =>
    normalizedChoice(alias) === normalized && options.includes(targetValue),
  )?.[1];
  return target ?? value;
}

export function normalizeFieldValues(fields: SkillField[], args: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...args };
  for (const field of fields) {
    const value = normalized[field.fieldKey];
    if (field.fieldType !== "select" || typeof value !== "string" || !field.validation.options) continue;
    normalized[field.fieldKey] = normalizeSelectValue(field.fieldKey, value, field.validation.options);
  }
  return normalized;
}

/** Validates collected values against the skill's field definitions. */
export function validateFieldValues(fields: SkillField[], args: Record<string, unknown>): string[] {
  const issues: string[] = [];
  const normalizedArgs = normalizeFieldValues(fields, args);
  for (const field of fields) {
    const raw = normalizedArgs[field.fieldKey];
    const present = raw !== undefined && raw !== null && String(raw).trim() !== "";
    if (!present) {
      if (field.required) issues.push(`${field.label} (${field.fieldKey}) belum diisi`);
      continue;
    }
    const value = String(raw);
    const { minLength, maxLength, pattern, options } = field.validation;
    if (minLength !== undefined && value.length < minLength) {
      issues.push(`${field.label} (${field.fieldKey}) minimal ${minLength} karakter`);
    } else if (maxLength !== undefined && value.length > maxLength) {
      issues.push(`${field.label} (${field.fieldKey}) maksimal ${maxLength} karakter`);
    } else if (pattern && !new RegExp(pattern).test(value)) {
      issues.push(`${field.label} (${field.fieldKey}) formatnya tidak valid`);
    } else if (field.fieldType === "email" && !EMAIL_PATTERN.test(value)) {
      issues.push(`${field.label} (${field.fieldKey}) formatnya tidak valid`);
    } else if (options && options.length > 0 && !options.includes(value)) {
      issues.push(`${field.label} (${field.fieldKey}) harus salah satu dari: ${options.join(", ")}`);
    }
  }
  return issues;
}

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

function missingDocuments(
  live: LiveGovAgent,
  operation: string,
  linkedDocumentFieldKeys: string[],
): string[] {
  const missing: string[] = [];
  for (const doc of documentFieldsFor(live, operation)) {
    if (!doc.required) continue;
    const linked = linkedDocumentFieldKeys.filter((key) => key === doc.fieldKey).length;
    if (linked < doc.minFiles) missing.push(`${doc.label} (${doc.fieldKey})`);
  }
  return missing;
}

function consentPrompt(gate: GateState, operation: string, fields: string[]): GateDecision {
  const consentId = crypto.randomUUID();
  const prompt: PromptDescriptor = {
    kind: "consent",
    consentId,
    purpose: `Pengumpulan dan pengiriman data untuk layanan ${operation}`,
    fields,
  };
  gate.consentId = consentId;
  gate.pendingPrompt = prompt;
  return { kind: "prompt", prompt, publicState: "awaiting_consent" };
}

function reviewPrompt(gate: GateState, live: LiveGovAgent, operation: string, args: Record<string, unknown>, preparedAttachments?: PreparedAttachment[]): GateDecision {
  const skill = resolveSkillForOperation(live, operation);
  const order = new Map((skill?.fields ?? []).map((field, index) => [field.fieldKey, index]));
  const labelOf = (key: string) =>
    skill?.fields.find((field) => field.fieldKey === key)?.label ?? key;
  const fields = Object.keys(args)
    .sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999))
    .map((fieldKey) => ({
      fieldKey,
      label: labelOf(fieldKey),
      value: String(args[fieldKey] ?? ""),
    }));
  const prompt: PromptDescriptor = {
    kind: "review",
    operation,
    reviewVersion: gate.reviewVersion,
    fields,
    attachments: (preparedAttachments ?? []).map((pa) => ({
      id: pa.attachmentId,
      displayName: pa.displayName,
      detectedMime: pa.detectedMime,
      byteSize: pa.byteSize,
      fieldKey: pa.fieldKey,
      eligible: pa.lockedAt === null || pa.invalidatedAt !== null,
      reasons: [],
    })),
  };
  gate.pendingPrompt = prompt;
  return { kind: "prompt", prompt, publicState: "awaiting_review" };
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
}): { gate: GateState; decision: GateDecision } {
  const { gate, live, operation, args, linkedDocumentFieldKeys, preparedAttachments } = input;

  if (gate.operation !== null && gate.operation !== operation) {
    const fresh = initialGateState();
    gate.checklist = fresh.checklist;
    gate.consentId = null;
    gate.confirmationId = null;
    gate.reviewVersion = 0;
    gate.pendingPrompt = null;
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
  const normalizedArgs = normalizeFieldValues(skill.fields, args);
  const fieldIssues = validateFieldValues(skill.fields, normalizedArgs);
  const missingDocs = missingDocuments(live, operation, linkedDocumentFieldKeys);
  if (fieldIssues.length > 0 || missingDocs.length > 0) {
    const parts: string[] = [];
    if (fieldIssues.length > 0) {
      parts.push(`Data belum lengkap: ${fieldIssues.join("; ")}.`);
    }
    if (missingDocs.length > 0) {
      parts.push(`Dokumen persyaratan belum dilampirkan: ${missingDocs.join(", ")}.`);
    }
    gate.checklist.fieldsComplete = false;
    return {
      gate,
      decision: {
        kind: "reject",
        message: `${parts.join(" ")} Minta warga melengkapinya lewat percakapan, lalu panggil ulang tool ini.`,
      },
    };
  }
  gate.checklist.fieldsComplete = true;
  gate.pendingArguments = normalizedArgs;

  if (preparedAttachments && preparedAttachments.length > 0) {
    gate.reviewVersion = Math.max(
      gate.reviewVersion,
      ...preparedAttachments.map((attachment) => attachment.reviewVersion),
    );
  }

  if (!gate.checklist.consentRecorded) {
    return { gate, decision: consentPrompt(gate, operation, Object.keys(normalizedArgs)) };
  }

  if (!gate.checklist.reviewAcknowledged) {
    return { gate, decision: reviewPrompt(gate, live, operation, normalizedArgs, preparedAttachments) };
  }

  if (!gate.checklist.confirmationAccepted) {
    return { gate, decision: confirmationPrompt(gate, operation) };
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
    if (pending.kind === "consent") {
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
    if (pending?.kind !== "consent" || pending.consentId !== turn.consentId) {
      return { gate, transition: { kind: "invalid-turn", prompt: pending } };
    }
    gate.pendingPrompt = null;
    if (!turn.accepted) {
      return { gate, transition: { kind: "reject-and-resume", message: CANCEL_MESSAGE } };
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
      transition: reviewPrompt(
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
  if (!complete || gate.operation !== operation || !gate.pendingArguments) {
    throw new Error("GATE_NOT_CLEARED");
  }
  const expected = JSON.stringify(gate.pendingArguments);
  const actual = JSON.stringify(args);
  if (expected !== actual) {
    throw new Error("GATE_ARGUMENT_MISMATCH");
  }
}
