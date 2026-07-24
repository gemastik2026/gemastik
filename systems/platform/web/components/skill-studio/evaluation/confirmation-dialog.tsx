"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { ConfirmationRequiredEvent } from "./types";

export function ConfirmationDialog({
  confirmation,
  onApprove,
  onReject,
}: {
  confirmation: ConfirmationRequiredEvent | null;
  onApprove: (confirmationId: string) => void;
  onReject: () => void;
}) {
  if (!confirmation) return null;

  return (
    <Dialog open>
      <DialogContent role="dialog" aria-label="Konfirmasi tool mutasi">
        <DialogHeader>
          <DialogTitle>Konfirmasi tool mutasi</DialogTitle>
          <DialogDescription>
            Skill ingin menjalankan tool berikut:
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 text-sm">
          <div className="rounded-lg border border-border p-3">
            <p className="font-medium">{confirmation.toolName}</p>
            {Object.keys(confirmation.arguments).length > 0 && (
              <div className="mt-2 space-y-1">
                {Object.entries(confirmation.arguments).map(([key, value]) => (
                  <div key={key} className="flex gap-2 text-xs">
                    <span className="font-medium text-muted-foreground w-20 shrink-0">{key}</span>
                    <span className="text-muted-foreground break-all">{value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            onClick={() => onApprove(confirmation.confirmationId)}
          >
            Setujui sekali
          </Button>
          <Button variant="outline" onClick={onReject}>
            Tolak
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
