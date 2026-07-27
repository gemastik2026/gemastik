"use client";

import { Plus } from "lucide-react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { AddSourceForm, type AddSourceInput } from "@/components/knowledge/add-source-form";
import type { KnowledgeBatchResult } from "@/lib/knowledge/types";

export function AddSourceSurface({ onSubmit, onBatchSubmit }: {
  onSubmit: (input: AddSourceInput) => Promise<unknown> | unknown;
  onBatchSubmit?: (files: File[]) => Promise<KnowledgeBatchResult>;
}) {
  const desktop = useMediaQuery("(min-width: 1024px)");
  if (desktop) {
    return <Dialog>
      <DialogTrigger render={<Button><Plus aria-hidden="true" />Tambah sumber</Button>} />
      <DialogContent>
        <DialogHeader><DialogTitle>Tambahkan sumber</DialogTitle></DialogHeader>
        <AddSourceForm onSubmit={onSubmit} onBatchSubmit={onBatchSubmit} />
      </DialogContent>
    </Dialog>;
  }
  return <Sheet>
    <SheetTrigger render={<Button><Plus aria-hidden="true" />Tambah sumber</Button>} />
    <SheetContent side="bottom">
      <SheetHeader><SheetTitle>Tambahkan sumber</SheetTitle></SheetHeader>
      <AddSourceForm onSubmit={onSubmit} onBatchSubmit={onBatchSubmit} />
    </SheetContent>
  </Sheet>;
}
