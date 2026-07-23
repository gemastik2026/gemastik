"use client";

import { useMemo, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SkillProposal } from "@/lib/skills/proposal";

export function ProposalDialog({
  proposal,
  onApply,
  onClose,
}: {
  proposal: SkillProposal;
  onApply: (proposal: SkillProposal, selected: Set<string>) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(() => new Set(proposal.operations.map((o) => o.path)));

  const togglePath = (path: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const label = (op: SkillProposal["operations"][number]): string => {
    switch (op.op) {
      case "create": return "Dibuat";
      case "update": return "Diubah";
      case "delete": return "Dihapus";
    }
  };

  const selectAll = () => setSelected(new Set(proposal.operations.map((o) => o.path)));
  const deselectAll = () => setSelected(new Set());

  const appliedProposal = useMemo<SkillProposal>(() => ({
    operations: proposal.operations.filter((o) => selected.has(o.path)),
  }), [proposal, selected]);

  return (
    <Dialog open={true} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Review Proposal AI</DialogTitle>
          <DialogDescription>
            Pilih perubahan yang akan diterapkan pada Skill.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 my-2">
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={selectAll}>
              Pilih semua
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={deselectAll}>
              Hapus semua
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          {proposal.operations.map((op) => (
            <label
              key={op.path}
              className="flex items-start gap-3 rounded-md border border-border p-3 cursor-pointer hover:bg-muted/50"
            >
              <Checkbox
                checked={selected.has(op.path)}
                onCheckedChange={() => togglePath(op.path)}
                aria-label={`${label(op)}: ${op.path}`}
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                    op.op === "create" ? "bg-green-100 text-green-800" :
                    op.op === "update" ? "bg-blue-100 text-blue-800" :
                    "bg-red-100 text-red-800"
                  }`}>
                    {label(op)}
                  </span>
                  <span className="text-sm font-mono truncate">{op.path}</span>
                </div>
                {op.op !== "delete" && op.text ? (
                  <pre className="mt-2 text-xs bg-muted p-2 rounded overflow-x-auto max-h-32 whitespace-pre-wrap">
                    {op.text.length > 500 ? op.text.slice(0, 500) + "..." : op.text}
                  </pre>
                ) : null}
              </div>
            </label>
          ))}
        </div>

        {proposal.operations.filter((o) => o.op === "update").length > 0 ? (
          <details className="mt-2">
            <summary className="text-xs text-muted-foreground cursor-pointer">
              Preview perubahan ({proposal.operations.filter((o) => o.op === "update").length} file)
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              {proposal.operations.filter((o): o is { op: "update"; path: string; text: string } => o.op === "update" && selected.has(o.path)).map((op) => (
                <div key={op.path} className="text-xs border border-border rounded p-2">
                  <p className="font-medium mb-1">{op.path}</p>
                  <pre className="bg-muted p-2 rounded overflow-x-auto max-h-40 whitespace-pre-wrap">
                    {op.text}
                  </pre>
                </div>
              ))}
            </div>
          </details>
        ) : null}

        <DialogFooter className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button
            type="button"
            onClick={() => onApply(appliedProposal, selected)}
            disabled={selected.size === 0}
          >
            {selected.size === proposal.operations.length
              ? "Terapkan semua"
              : `Terapkan file terpilih (${selected.size})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
