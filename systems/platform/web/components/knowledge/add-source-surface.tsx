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
import { t } from "@/lib/i18n";

export function AddSourceSurface({
  onSubmit,
  ownerOptions = [],
  institutionName,
  batchBasePath,
  defaultOpen = false,
}: {
  onSubmit: (input: AddSourceInput) => unknown;
  ownerOptions?: PlatformOwnerOption[] | undefined;
  institutionName?: string | undefined;
  batchBasePath?: string | undefined;
  defaultOpen?: boolean | undefined;
}) {
  const desktop = useMediaQuery("(min-width: 1024px)");
  if (desktop) {
    return (
      <Dialog defaultOpen={defaultOpen}>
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
            <DialogTitle>{t("ui.tambahkan-sumber.97d6f173")}</DialogTitle>
          </DialogHeader>
          <AddSourceForm
            onSubmit={onSubmit}
            ownerOptions={ownerOptions}
            institutionName={institutionName}
            batchBasePath={batchBasePath}
          />
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Sheet defaultOpen={defaultOpen}>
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
          <SheetTitle>{t("ui.tambahkan-sumber.97d6f173")}</SheetTitle>
        </SheetHeader>
        <AddSourceForm
          onSubmit={onSubmit}
          ownerOptions={ownerOptions}
          institutionName={institutionName}
          batchBasePath={batchBasePath}
        />
      </SheetContent>
    </Sheet>
  );
}
