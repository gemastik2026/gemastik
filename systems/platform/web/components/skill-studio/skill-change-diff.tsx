"use client";

import { CheckIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SkillProposalOperation } from "@/lib/skills/types";

const LABELS: Record<SkillProposalOperation["kind"], { label: string; className: string }> = {
  create: { label: "Dibuat", className: "bg-green-100 text-green-800" },
  update: { label: "Diubah", className: "bg-blue-100 text-blue-800" },
  delete: { label: "Dihapus", className: "bg-red-100 text-red-800" },
};

export function SkillChangeDiff({
  operation,
  accepted,
  rejected,
  onAccept,
  onReject,
  readOnly = false,
}: {
  operation: SkillProposalOperation;
  accepted: boolean;
  rejected: boolean;
  onAccept: (operationId: string) => void;
  onReject: (operationId: string) => void;
  readOnly?: boolean;
}) {
  const { label, className } = LABELS[operation.kind];

  return (
    <div
      className={`rounded-md border p-3 ${
        accepted
          ? "border-green-300 bg-green-50"
          : rejected
            ? "border-red-300 bg-red-50 opacity-60"
            : "border-border"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${className}`}>{label}</span>
          <span className="text-sm font-mono truncate">{operation.path}</span>
        </div>
        {!readOnly ? (
          <div className="flex shrink-0 gap-1">
            <Button
              type="button"
              variant={accepted ? "default" : "outline"}
              size="sm"
              onClick={() => {
                onAccept(operation.id);
              }}
              disabled={rejected}
              aria-label={`Terima perubahan ${operation.path}`}
            >
              <CheckIcon />
              Terima
            </Button>
            <Button
              type="button"
              variant={rejected ? "destructive" : "outline"}
              size="sm"
              onClick={() => {
                onReject(operation.id);
              }}
              disabled={accepted}
              aria-label={`Tolak perubahan ${operation.path}`}
            >
              <XIcon />
              Tolak
            </Button>
          </div>
        ) : null}
      </div>

      {operation.kind !== "delete" && (operation.before !== null || operation.after !== null) ? (
        <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
          {operation.before !== null ? (
            <div>
              <p className="font-medium text-muted-foreground mb-1">Sebelum</p>
              <pre className="bg-muted p-2 rounded overflow-x-auto max-h-32 whitespace-pre-wrap">
                {operation.before.length > 500
                  ? operation.before.slice(0, 500) + "..."
                  : operation.before}
              </pre>
            </div>
          ) : null}
          {operation.after !== null ? (
            <div>
              <p className="font-medium text-muted-foreground mb-1">Sesudah</p>
              <pre className="bg-muted p-2 rounded overflow-x-auto max-h-32 whitespace-pre-wrap">
                {operation.after.length > 500
                  ? operation.after.slice(0, 500) + "..."
                  : operation.after}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
