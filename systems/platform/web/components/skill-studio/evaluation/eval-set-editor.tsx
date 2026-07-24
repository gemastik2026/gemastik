"use client";

import { useState } from "react";
import { AlertCircleIcon, Check, LoaderCircle, Sparkles, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import type { EvalCase } from "@/lib/skill-evaluations/contracts";

export function EvalSetEditor({
  evalSet,
  disabled,
  onGenerate,
  onApprove,
}: {
  evalSet: EvalCase[];
  disabled: boolean;
  onGenerate: () => void;
  onApprove: (evalSet: EvalCase[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftSet, setDraftSet] = useState<EvalCase[]>(evalSet);

  if (evalSet.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Set Evaluasi</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground mb-3">
            Buat skenario evaluasi untuk mengukur performa skill.
          </p>
          <Button onClick={onGenerate} disabled={disabled}>
            <Sparkles />
            Buat skenario dengan AI
          </Button>
        </CardContent>
      </Card>
    );
  }

  const setToShow = editing ? draftSet : evalSet;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Set Evaluasi
          {!editing && evalSet.length > 0 && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {evalSet.length} skenario
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {setToShow.map((c, i) => (
          <div key={c.id} className="rounded-lg border border-border p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm font-medium">{c.name}</span>
              {editing && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Hapus ${c.name}`}
                  onClick={() => setDraftSet((prev) => prev.filter((_, j) => j !== i))}
                >
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground whitespace-pre-wrap">{c.prompt}</p>
            {c.expectedOutput && (
              <p className="text-xs text-muted-foreground/70 whitespace-pre-wrap">
                <span className="font-medium">Output:</span> {c.expectedOutput}
              </p>
            )}
            {c.assertions.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {c.assertions.map((a) => (
                  <span
                    key={a.id}
                    className="inline-flex items-center rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                  >
                    {a.kind}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}

        {!editing ? (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onApprove(evalSet)} disabled={disabled}>
              <Check />
              Setujui eval set
            </Button>
            <Button variant="outline" onClick={onGenerate} disabled={disabled}>
              <Sparkles />
              Buat ulang
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraftSet(evalSet);
                setEditing(true);
              }}
            >
              Edit manual
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onApprove(draftSet)} disabled={disabled}>
              <Check />
              Setujui eval set
            </Button>
            <Button variant="outline" onClick={() => setEditing(false)}>
              Batal
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
