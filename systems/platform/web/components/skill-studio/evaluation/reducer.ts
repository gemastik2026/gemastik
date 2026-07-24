import type { EvaluationUiState, ConfirmationRequiredEvent, BenchmarkReadyEvent, CandidateReadyEvent, OptimizationProgressEvent, EvaluationErrorEvent } from "./types";
import type { EvaluationEvent } from "@/lib/skill-evaluations/contracts";

export function initialEvaluationUiState(): EvaluationUiState {
  return {
    sessionId: null,
    sessionState: null,
    lastEventId: 0,
    evalSet: [],
    evalSetApproved: false,
    triggerSet: [],
    triggerSetApproved: false,
    runs: {},
    pendingConfirmation: null,
    benchmark: null,
    candidates: [],
    optimization: [],
    selectedCandidateId: null,
    error: null,
  };
}

export function reduceEvaluationEvent(state: EvaluationUiState, event: EvaluationEvent): EvaluationUiState {
  if (event.eventId <= state.lastEventId) return state;
  if (event.eventId !== state.lastEventId + 1) {
  }

  const next: EvaluationUiState = { ...state, lastEventId: event.eventId };

  switch (event.type) {
    case "session_state":
      next.sessionState = (event as any).state || null;
      break;
    case "eval_set_proposed":
      next.evalSet = (event as any).cases || [];
      break;
    case "run_progress":
      if ((event as any).runId) {
        next.runs = { ...next.runs, [(event as any).runId]: { runId: (event as any).runId, caseId: (event as any).caseId || "", status: "running", progress: (event as any).progress } };
      }
      break;
    case "confirmation_required":
      next.pendingConfirmation = event as any;
      break;
    case "run_completed":
      if ((event as any).runId && state.runs[(event as any).runId]) {
        next.runs = { ...next.runs, [(event as any).runId]: { ...state.runs[(event as any).runId], status: "completed" } };
      }
      break;
    case "benchmark_ready":
      next.benchmark = event as any;
      break;
    case "candidate_ready":
      next.candidates = [...next.candidates, event as any];
      break;
    case "optimization_progress":
      next.optimization = [...next.optimization, event as any];
      break;
    case "promotion_ready":
      next.sessionState = "ready_for_promotion";
      break;
    case "error":
      next.error = event as EvaluationErrorEvent;
      break;
    default:
      const _exhaustive: never = event;
      break;
  }

  return next;
}
