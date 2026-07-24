"use client";

import { useMemo, useState, useTransition } from "react";
import { AlertCircleIcon, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useSkillEvaluation } from "./use-skill-evaluation";
import { EvalSetEditor } from "./eval-set-editor";
import { BenchmarkProgress } from "./benchmark-progress";
import { ConfirmationDialog } from "./confirmation-dialog";
import { BenchmarkReview } from "./benchmark-review";
import { CandidateReview } from "./candidate-review";
import { DescriptionOptimizer } from "./description-optimizer";
import { promoteCandidate } from "@/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions";

interface Props {
  slug: string;
  agentId: string;
  skillId: string;
  revisionId: string;
}

export function EvaluationWorkspace({ slug, agentId, skillId, revisionId }: Props) {
  const { state, createSession, command } = useSkillEvaluation(slug, skillId);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [promotePending, startPromoteTransition] = useTransition();
  const [promoteError, setPromoteError] = useState<string | null>(null);

  const candidateRounds = useMemo(() => {
    const grouped: Array<{
      round: number;
      candidates: Array<{
        candidateId: string;
        status: string;
        assertionPassRate: number;
        humanPreferenceRate: number;
      }>;
    }> = [];
    const maxCandidates = 6;
    const candidatesPerRound = 3;
    for (let i = 0; i < Math.min(state.candidates.length, maxCandidates); i += candidatesPerRound) {
      grouped.push({
        round: grouped.length + 1,
        candidates: state.candidates.slice(i, i + candidatesPerRound).map((c) => ({
          candidateId: c.candidateId,
          status: "valid",
          assertionPassRate: 0,
          humanPreferenceRate: 0,
        })),
      });
    }
    return grouped;
  }, [state.candidates]);

  const optimizationResult = useMemo(() => {
    if (!state.optimization.length) return undefined;
    const last = state.optimization[state.optimization.length - 1];
    return {
      iterations: state.optimization.map((o) => ({
        iteration: o.iteration,
        description: "",
        trainScore: o.score ?? 0,
        testScore: o.score ?? 0,
        trainConsistency: 0,
        testConsistency: 0,
      })),
      selected: last.score != null ? { description: "", testScore: last.score } : undefined,
      originalScore: 0,
    };
  }, [state.optimization]);

  return (
    <div className="space-y-6">
      {state.error && (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>{state.error.message}</AlertDescription>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => command({ intent: "cancel" })}
          >
            Mulai ulang
          </Button>
        </Alert>
      )}

      {!state.sessionId ? (
        <div className="flex flex-col items-center gap-4 py-12">
          <p className="text-sm text-muted-foreground">
            Mulai sesi evaluasi untuk mengukur performa skill.
          </p>
          <Button onClick={createSession}>Mulai sesi evaluasi</Button>
        </div>
      ) : (
        <>
          <EvalSetEditor
            evalSet={state.evalSet}
            disabled={!state.sessionId || state.evalSetApproved}
            onGenerate={() => command({ intent: "generate_eval_set" })}
            onApprove={(evalSet) => command({ intent: "approve_eval_set", evalSet })}
          />

          <BenchmarkProgress
            runs={state.runs}
            sessionState={state.sessionState}
            evalSetApproved={state.evalSetApproved}
            onRun={(repetitions) => command({ intent: "run_benchmark", repetitions })}
          />

          <ConfirmationDialog
            confirmation={state.pendingConfirmation}
            onApprove={(confirmationId) => command({ intent: "submit_feedback", feedback: [] })}
            onReject={() => command({ intent: "cancel" })}
          />

          <BenchmarkReview
            benchmark={state.benchmark}
            onImprove={() => command({ intent: "generate_candidates" })}
            onFeedback={
              state.sessionState === "reviewing"
                ? (feedback) => command({ intent: "submit_feedback", feedback })
                : undefined
            }
          />

          {candidateRounds.length > 0 && (
            <CandidateReview
              rounds={candidateRounds}
              selectedCandidateId={selectedCandidateId ?? undefined}
              onSelect={(candidateId) => {
                setSelectedCandidateId(candidateId);
              }}
              onImprove={() => command({ intent: "generate_candidates" })}
            />
          )}

          {state.sessionState === "ready_for_promotion" && (
            <div className="space-y-4">
              {promoteError && (
                <Alert variant="destructive">
                  <AlertCircleIcon />
                  <AlertTitle>Promosi gagal</AlertTitle>
                  <AlertDescription>{promoteError}</AlertDescription>
                </Alert>
              )}
              <Alert>
                <AlertCircleIcon />
                <AlertTitle>Kandidat siap dipromosikan</AlertTitle>
                <AlertDescription>
                  Kandidat yang dipilih akan menjadi revisi baru skill. Revisi ini tidak mengubah versi Agent secara otomatis.
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                disabled={!selectedCandidateId || promotePending}
                onClick={() => {
                  if (!state.sessionId || !selectedCandidateId) return;
                  setPromoteError(null);
                  startPromoteTransition(async () => {
                    try {
                      const result = await promoteCandidate(
                        slug, agentId, state.sessionId!, selectedCandidateId, revisionId,
                      );
                      if (result.status !== "success") {
                        setPromoteError(result.message ?? "Promosi gagal.");
                      }
                    } catch (err) {
                      setPromoteError(err instanceof Error ? err.message : "Promosi gagal.");
                    }
                  });
                }}
              >
                {promotePending ? (
                  <><LoaderCircle aria-hidden="true" className="animate-spin" /> Mempromosikan</>
                ) : (
                  "Promosikan kandidat"
                )}
              </Button>
            </div>
          )}

          {optimizationResult && (
            <DescriptionOptimizer
              result={optimizationResult}
              onMerge={(description) => {
                command({ intent: "generate_candidates" });
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
