"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import type { BenchmarkReadyEvent } from "./types";
import type { AdminFeedback } from "@/lib/skill-evaluations/contracts";

export function BenchmarkReview({
  benchmark,
  onImprove,
  onFeedback,
}: {
  benchmark: BenchmarkReadyEvent | null;
  onImprove: () => void;
  onFeedback?: (feedback: AdminFeedback[]) => void;
}) {
  const [preferences, setPreferences] = useState<Record<string, "A" | "B" | "tie">>({});
  const [blind, setBlind] = useState(true);

  function toggleTie(caseId: string) {
    setPreferences((p) => {
      const next = { ...p };
      if (p[caseId] === "tie") {
        delete next[caseId];
      } else {
        next[caseId] = "tie";
      }
      return next;
    });
  }

  if (!benchmark) return null;

  const configurations = benchmark.configurations as Array<{
    id: string;
    label: string;
    artifact: { output: string; toolNames: string[] };
  }>;

  if (configurations.length < 2) return null;

  const pairs: Array<{
    left: typeof configurations[0];
    right: typeof configurations[0];
    caseId: string;
  }> = [];
  for (let i = 0; i < configurations.length - 1; i += 2) {
    pairs.push({
      left: configurations[i],
      right: configurations[i + 1],
      caseId: `${i}-${i + 1}`,
    });
  }

  const submitFeedback = () => {
    if (!onFeedback) return;
    const feedback: AdminFeedback[] = Object.entries(preferences).map(([caseId, preferred]) => ({
      caseId,
      preferred,
      comment: "",
      criticalAssertionIds: [],
    }));
    onFeedback(feedback);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Review Benchmark</CardTitle>
          <Button
            variant="outline"
            size="xs"
            onClick={() => setBlind((b) => !b)}
          >
            {blind ? "Tampilkan label" : "Sembunyikan label"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {pairs.map(({ left, right, caseId }) => {
          const pref = preferences[caseId];

          return (
            <div key={caseId}>
              <div className="grid grid-cols-2 gap-4">
                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={pref === "A"}
                  className={`rounded-lg border p-3 cursor-pointer transition-colors ${
                    pref === "A"
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-muted-foreground/30"
                  }`}
                  onClick={() => setPreferences((p) => ({ ...p, [caseId]: "A" satisfies "A" | "B" | "tie" }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setPreferences((p) => ({ ...p, [caseId]: "A" }));
                    }
                  }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <Badge variant="outline">A</Badge>
                    {pref === "A" && (
                      <span className="text-primary">
                        <Check className="size-4" />
                      </span>
                    )}
                  </div>
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap line-clamp-6">
                      {left.artifact.output}
                    </p>
                    {left.artifact.toolNames.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {left.artifact.toolNames.map((name) => (
                          <span
                            key={name}
                            className="text-[10px] text-muted-foreground/60 bg-muted px-1 py-0.5 rounded"
                          >
                            {name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  aria-pressed={pref === "B"}
                  className={`rounded-lg border p-3 cursor-pointer transition-colors ${
                    pref === "B"
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-muted-foreground/30"
                  }`}
                  onClick={() => setPreferences((p) => ({ ...p, [caseId]: "B" satisfies "A" | "B" | "tie" }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setPreferences((p) => ({ ...p, [caseId]: "B" }));
                    }
                  }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <Badge variant="outline">B</Badge>
                    {pref === "B" && (
                      <span className="text-primary">
                        <Check className="size-4" />
                      </span>
                    )}
                  </div>
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground whitespace-pre-wrap line-clamp-6">
                      {right.artifact.output}
                    </p>
                    {right.artifact.toolNames.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {right.artifact.toolNames.map((name) => (
                          <span
                            key={name}
                            className="text-[10px] text-muted-foreground/60 bg-muted px-1 py-0.5 rounded"
                          >
                            {name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex justify-center mt-2">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => toggleTie(caseId)}
                  aria-pressed={pref === "tie"}
                >
                  Seri
                </Button>
              </div>

              <Separator className="mt-4" />
            </div>
          );
        })}

        <div className="flex flex-wrap gap-2">
          {onFeedback && (
            <Button onClick={submitFeedback} disabled={Object.keys(preferences).length === 0}>
              Kirim preferensi
            </Button>
          )}
          <Button variant="outline" onClick={onImprove}>
            Generate kandidat baru
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
