import { z } from "zod";

export type RuntimeState =
  | "discovering"
  | "clarifying"
  | "handoff_pending"
  | "collecting"
  | "reviewing"
  | "confirmation_pending"
  | "executing"
  | "case_created"
  | "completed"
  | "failed"
  | "human_handoff";

export const runtimeStateSchema = z.enum([
  "discovering",
  "clarifying",
  "handoff_pending",
  "collecting",
  "reviewing",
  "confirmation_pending",
  "executing",
  "case_created",
  "completed",
  "failed",
  "human_handoff",
]);

export type RuntimeCommand =
  | { type: "message.send"; text: string }
  | { type: "consent.decide"; consentId: string; accepted: boolean }
  | { type: "field.submit"; fieldKey: string; value: unknown }
  | { type: "review.edit"; fieldKey: string }
  | { type: "review.accept" }
  | { type: "action.confirm"; confirmationId: string }
  | { type: "case.refresh"; caseReference: string }
  | { type: "handoff.request" }
  | { type: "session.reset" };

const messageSendSchema = z.object({
  type: z.literal("message.send"),
  text: z.string().min(1).max(10000),
}).strict();

const consentDecideSchema = z.object({
  type: z.literal("consent.decide"),
  consentId: z.string().min(1),
  accepted: z.boolean(),
}).strict();

const fieldSubmitSchema = z.object({
  type: z.literal("field.submit"),
  fieldKey: z.string().min(1),
  value: z.unknown(),
}).strict();

const reviewEditSchema = z.object({
  type: z.literal("review.edit"),
  fieldKey: z.string().min(1),
}).strict();

const reviewAcceptSchema = z.object({
  type: z.literal("review.accept"),
}).strict();

const actionConfirmSchema = z.object({
  type: z.literal("action.confirm"),
  confirmationId: z.string().min(1),
}).strict();

const caseRefreshSchema = z.object({
  type: z.literal("case.refresh"),
  caseReference: z.string().min(1),
}).strict();

const handoffRequestSchema = z.object({
  type: z.literal("handoff.request"),
}).strict();

const sessionResetSchema = z.object({
  type: z.literal("session.reset"),
}).strict();

export const runtimeCommandSchema = z.discriminatedUnion("type", [
  messageSendSchema,
  consentDecideSchema,
  fieldSubmitSchema,
  reviewEditSchema,
  reviewAcceptSchema,
  actionConfirmSchema,
  caseRefreshSchema,
  handoffRequestSchema,
  sessionResetSchema,
]);

export type CitizenCommandEnvelope = {
  expectedRevision: number;
  command: RuntimeCommand;
};

export const citizenCommandEnvelopeSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  command: runtimeCommandSchema,
}).strict();

export type Citation = {
  sourceId: string;
  title: string;
  location: Record<string, unknown>;
};

const citationSchema = z.object({
  sourceId: z.string().min(1),
  title: z.string().min(1),
  location: z.record(z.string(), z.unknown()),
}).strict();

export type PublicDocumentView = {
  reference: string;
  title: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  downloadHref: string;
};

export const publicDocumentViewSchema = z.object({
  reference: z.string().min(1),
  title: z.string().min(1),
  fileName: z.string().min(1),
  mediaType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  downloadHref: z.string().min(1),
}).strict();

export type PublicCaseStatusView = {
  code: string;
  label: string;
  actor: string;
  nextAction: string;
};

const publicCaseStatusViewSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
  actor: z.string().min(1),
  nextAction: z.string(),
}).strict();

export type PublicCaseSummary = {
  selectionHandle: string;
  caseType: "application" | "objection";
  registrationNumber: string;
  submittedAt: string;
  applicantName: string;
  subject: string;
  status: PublicCaseStatusView;
};

export const publicCaseSummarySchema = z.object({
  selectionHandle: z.string().min(1),
  caseType: z.enum(["application", "objection"]),
  registrationNumber: z.string().min(1),
  submittedAt: z.string().min(1),
  applicantName: z.string().min(1),
  subject: z.string().min(1),
  status: publicCaseStatusViewSchema,
}).strict();

export type PublicTimelineView = {
  reference: string;
  occurredAt: string;
  actor: string;
  label: string;
  description: string | null;
  state: "complete" | "current";
  document: PublicDocumentView | null;
};

const publicTimelineViewSchema = z.object({
  reference: z.string().min(1),
  occurredAt: z.string().min(1),
  actor: z.string().min(1),
  label: z.string().min(1),
  description: z.string().nullable(),
  state: z.enum(["complete", "current"]),
  document: publicDocumentViewSchema.nullable(),
}).strict();

export type PublicCaseView = Omit<PublicCaseSummary, "selectionHandle"> & {
  platformReference: string;
  fields: Array<{ key: string; label: string; value: string }>;
  timeline: PublicTimelineView[];
  documents: PublicDocumentView[];
  receipt: PublicDocumentView | null;
  refreshedAt: string;
};

const caseFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.string(),
}).strict();

export const publicCaseViewSchema = z.object({
  platformReference: z.string().min(1),
  registrationNumber: z.string().min(1),
  submittedAt: z.string().min(1),
  applicantName: z.string().min(1),
  subject: z.string().min(1),
  status: publicCaseStatusViewSchema,
  caseType: z.enum(["application", "objection"]),
  fields: z.array(caseFieldSchema),
  timeline: z.array(publicTimelineViewSchema),
  documents: z.array(publicDocumentViewSchema),
  receipt: publicDocumentViewSchema.nullable(),
  refreshedAt: z.string().min(1),
}).strict();

export type PublicCasePage = {
  items: PublicCaseSummary[];
  nextCursor: string | null;
};

export const publicCasePageSchema = z.object({
  items: z.array(publicCaseSummarySchema),
  nextCursor: z.string().nullable(),
}).strict();

export type PublicCaseSearchInput =
  | { kind: "list"; caseType?: "application" | "objection"; cursor?: string; limit?: number }
  | { kind: "lookup"; lookup: { type: "registration_number" | "nik"; value: string }; limit?: number };

export type PublicUploadIntentRequest = {
  purpose: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  checksumSha256: string;
};

export type PublicUploadIntentView = {
  reference: string;
  method: "PUT" | "POST";
  uploadUrl: string;
  headers: Record<string, string>;
  expiresAt: string;
};

export const publicUploadIntentViewSchema = z.object({
  reference: z.string().min(1),
  method: z.enum(["PUT", "POST"]),
  uploadUrl: z.string().min(1),
  headers: z.record(z.string(), z.string()),
  expiresAt: z.string().min(1),
}).strict();

export type PublicDocumentResolution =
  | { kind: "redirect"; url: string; expiresAt: string }
  | { kind: "stream"; mediaType: string; fileName: string; body: ReadableStream<Uint8Array> };

export type PromptUnion =
  | { type: "clarification"; question: string }
  | { type: "consent"; consentId: string; purpose: string; fields: string[] }
  | { type: "field"; key: string; label: string; fieldType: string; required: boolean }
  | { type: "review"; fields: Array<{ key: string; label: string; displayValue: string }> }
  | { type: "confirmation"; confirmationId: string; summary: string }
  | { type: "handoff"; reason: string };

const clarificationPromptSchema = z.object({
  type: z.literal("clarification"),
  question: z.string().min(1),
}).strict();

const consentPromptSchema = z.object({
  type: z.literal("consent"),
  consentId: z.string().min(1),
  purpose: z.string().min(1),
  fields: z.array(z.string()),
}).strict();

const fieldPromptSchema = z.object({
  type: z.literal("field"),
  key: z.string().min(1),
  label: z.string().min(1),
  fieldType: z.string().min(1),
  required: z.boolean(),
}).strict();

const reviewPromptSchema = z.object({
  type: z.literal("review"),
  fields: z.array(z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    displayValue: z.string(),
  }).strict()),
}).strict();

const confirmationPromptSchema = z.object({
  type: z.literal("confirmation"),
  confirmationId: z.string().min(1),
  summary: z.string().min(1),
}).strict();

const handoffPromptSchema = z.object({
  type: z.literal("handoff"),
  reason: z.string().min(1),
}).strict();

const promptSchema = z.discriminatedUnion("type", [
  clarificationPromptSchema,
  consentPromptSchema,
  fieldPromptSchema,
  reviewPromptSchema,
  confirmationPromptSchema,
  handoffPromptSchema,
]);

export type CitizenTurnResult = {
  revision: number;
  state: RuntimeState;
  agent: { id: string; name: string; institutionId: string; institutionName: string } | null;
  skill: { id: string; name: string } | null;
  message: string;
  citations: Citation[];
  prompt: PromptUnion | null;
  caseReference: { opaqueId: string; externalReference: string } | null;
  error: { code: string; message: string; retryable: boolean } | null;
};

const agentInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  institutionId: z.string().min(1),
  institutionName: z.string().min(1),
}).strict();

const skillInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
}).strict();

const caseRefSchema = z.object({
  opaqueId: z.string().min(1),
  externalReference: z.string().min(1),
}).strict();

const errorInfoSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
  retryable: z.boolean(),
}).strict();

export const citizenTurnResultSchema = z.object({
  revision: z.number().int().nonnegative(),
  state: runtimeStateSchema,
  agent: agentInfoSchema.nullable(),
  skill: skillInfoSchema.nullable(),
  message: z.string().min(1),
  citations: z.array(citationSchema),
  prompt: promptSchema.nullable(),
  caseReference: caseRefSchema.nullable(),
  error: errorInfoSchema.nullable(),
}).strict();
