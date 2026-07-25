"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SkillProposal } from "@/lib/skills/types";
import { SkillChangeDiff } from "./skill-change-diff";

export function ProposalDialog({
  proposal,
  acceptedOperationIds,
  rejectedOperationIds,
  onAccept,
  onReject,
  onApply,
  onClose,
}: {
  proposal: SkillProposal;
  acceptedOperationIds: string[];
  rejectedOperationIds: string[];
  onAccept: (operationId: string) => void;
  onReject: (operationId: string) => void;
  onApply: (proposal: SkillProposal) => void;
  onClose: () => void;
}) {
  const allDecided = proposal.operations.every(
    (op) => acceptedOperationIds.includes(op.id) || rejectedOperationIds.includes(op.id),
  );

  return (
    <Dialog open={true} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Review Proposal AI</DialogTitle>
          <DialogDescription>
            Terima atau tolak setiap perubahan yang diusulkan AI.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 my-2">
          {proposal.operations.map((op) => (
            <SkillChangeDiff
              key={op.id}
              operation={op}
              accepted={acceptedOperationIds.includes(op.id)}
              rejected={rejectedOperationIds.includes(op.id)}
              onAccept={onAccept}
              onReject={onReject}
            />
          ))}
        </div>

        <DialogFooter className="flex gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button
            type="button"
            onClick={() => onApply(proposal)}
            disabled={!allDecided || acceptedOperationIds.length === 0}
          >
            Terapkan perubahan ({acceptedOperationIds.length})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
