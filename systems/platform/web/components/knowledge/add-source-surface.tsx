"use client";

import { Plus } from "lucide-react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { AddSourceForm, type AddSourceInput } from "@/components/knowledge/add-source-form";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";

export function AddSourceSurface({
  onSubmit,
  ownerOptions = [],
  batchBasePath,
}: {
  onSubmit: (input: AddSourceInput) => unknown;
  ownerOptions?: PlatformOwnerOption[];
  batchBasePath?: string;
}) {
  const desktop = useMediaQuery("(min-width: 1024px)");
  if (desktop) {
    return (
      <Dialog>
        <DialogTrigger
          render={
            <Button>
              <Plus aria-hidden="true" />
              Tambah sumber
            </Button>
          }
        />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Tambahkan sumber</DialogTitle>
          </DialogHeader>
          <AddSourceForm
            onSubmit={onSubmit}
            ownerOptions={ownerOptions}
            batchBasePath={batchBasePath}
          />
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Sheet>
      <SheetTrigger
        render={
          <Button>
            <Plus aria-hidden="true" />
            Tambah sumber
          </Button>
        }
      />
      <SheetContent side="bottom">
        <SheetHeader>
          <SheetTitle>Tambahkan sumber</SheetTitle>
        </SheetHeader>
        <AddSourceForm
          onSubmit={onSubmit}
          ownerOptions={ownerOptions}
          batchBasePath={batchBasePath}
        />
      </SheetContent>
    </Sheet>
  );
}
