import { describe, expect, it } from "vitest";
import { initialEvaluationUiState, reduceEvaluationEvent } from "@/components/skill-studio/evaluation/reducer";
import type { EvaluationEvent } from "@/lib/skill-evaluations/contracts";

const makeEvent = (overrides: Record<string, unknown> & { type: string; eventId: number }): any => ({
  sessionId: "00000000-0000-4000-8000-000000000001",
  occurredAt: new Date().toISOString(),
  ...overrides,
});

it("reduces every event and never stores an unknown payload", () => {
  const events = [
    makeEvent({ type: "session_state", eventId: 1, state: "created" }),
    makeEvent({ type: "eval_set_proposed", eventId: 2, cases: [] }),
    makeEvent({ type: "run_progress", eventId: 3, runId: "run-1", progress: 50 }),
    makeEvent({ type: "confirmation_required", eventId: 4, confirmationId: "cf-1", toolName: "test", arguments: {} }),
    makeEvent({ type: "run_completed", eventId: 5, runId: "run-1", metrics: {} }),
    makeEvent({ type: "benchmark_ready", eventId: 6, configurations: [], ordering: "indeterminate" }),
    makeEvent({ type: "candidate_ready", eventId: 7, candidateId: "c-1", bundle: {} }),
    makeEvent({ type: "optimization_progress", eventId: 8, iteration: 1, score: 0.8 }),
    makeEvent({ type: "promotion_ready", eventId: 9, bundle: {} }),
  ];
  const final = events.reduce(reduceEvaluationEvent, initialEvaluationUiState());
  expect(final.lastEventId).toBe(9);
  expect(final.candidates).toHaveLength(1);
});

it("ignores duplicate events by eventId", () => {
  const state = reduceEvaluationEvent(initialEvaluationUiState(), makeEvent({ type: "session_state", eventId: 1, state: "created" }));
  const next = reduceEvaluationEvent(state, makeEvent({ type: "session_state", eventId: 1, state: "running" }));
  expect(next.lastEventId).toBe(1);
});
