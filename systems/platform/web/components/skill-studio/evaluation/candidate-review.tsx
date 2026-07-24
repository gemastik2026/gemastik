"use client";

interface CandidateReviewProps {
  rounds: Array<{
    round: number;
    candidates: Array<{
      candidateId: string;
      status: string;
      assertionPassRate: number;
      humanPreferenceRate: number;
      patch?: { rationale: string; operations: Array<{ op: string; path: string }> };
    }>;
  }>;
  selectedCandidateId?: string;
  onSelect: (candidateId: string) => void;
  onImprove: () => void;
}

export function CandidateReview({ rounds, selectedCandidateId, onSelect, onImprove }: CandidateReviewProps) {
  if (!rounds.length) return null;

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold">Kandidat perbaikan</h3>
      {rounds.slice(0, 2).map((round) => (
        <div key={round.round} className="space-y-2">
          <h4 className="text-sm font-medium text-muted-foreground">Putaran {round.round}</h4>
          {round.candidates.map((candidate) => (
            <div key={candidate.candidateId} className="border rounded-lg p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="space-y-1">
                  <div className="text-sm">
                    Akurasi: {(candidate.assertionPassRate * 100).toFixed(0)}%
                  </div>
                  {candidate.patch?.rationale && (
                    <p className="text-sm text-muted-foreground">{candidate.patch.rationale}</p>
                  )}
                </div>
                <button
                  role="radio"
                  aria-checked={selectedCandidateId === candidate.candidateId}
                  aria-label={`Pilih kandidat dengan akurasi ${(candidate.assertionPassRate * 100).toFixed(0)}%`}
                  onClick={() => onSelect(candidate.candidateId)}
                  className="px-3 py-1.5 rounded-md border text-sm"
                  disabled={candidate.status === "invalid"}
                >
                  {selectedCandidateId === candidate.candidateId ? "Terpilih" : "Pilih"}
                </button>
              </div>
              {candidate.status === "invalid" && (
                <p className="text-xs text-destructive">Kandidat tidak valid</p>
              )}
            </div>
          ))}
        </div>
      ))}
      <button onClick={onImprove} className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm">
        Buat kandidat baru
      </button>
    </div>
  );
}
