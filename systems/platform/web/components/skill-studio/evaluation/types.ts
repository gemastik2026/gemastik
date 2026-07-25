import type { EvaluationState, EvalCase, TriggerCase } from "@/lib/skill-evaluations/contracts";

export type RunProgress = {
  runId: string;
  caseId: string;
  status: "queued" | "running" | "completed" | "failed";
  progress?: number;
};

export type ConfirmationRequiredEvent = {
  type: "confirmation_required";
  eventId: number;
  sessionId: string;
  occurredAt: string;
  confirmationId: string;
  toolName: string;
  arguments: Record<string, string>;
};

export type BenchmarkReadyEvent = {
  type: "benchmark_ready";
  eventId: number;
  configurations: unknown[];
  ordering: string;
};

export type CandidateReadyEvent = {
  type: "candidate_ready";
  eventId: number;
  candidateId: string;
  bundle: unknown;
};

export type OptimizationProgressEvent = {
  type: "optimization_progress";
  eventId: number;
  iteration: number;
  score: number | null;
};

export type EvaluationErrorEvent = {
  type: "error";
  eventId: number;
  code: string;
  message: string;
};

export type EvaluationUiState = {
  sessionId: string | null;
  sessionState: EvaluationState | null;
  lastEventId: number;
  evalSet: EvalCase[];
  evalSetApproved: boolean;
  triggerSet: TriggerCase[];
  triggerSetApproved: boolean;
  runs: Record<string, RunProgress>;
  pendingConfirmation: ConfirmationRequiredEvent | null;
  benchmark: BenchmarkReadyEvent | null;
  candidates: CandidateReadyEvent[];
  optimization: OptimizationProgressEvent[];
  selectedCandidateId: string | null;
  error: EvaluationErrorEvent | null;
};
