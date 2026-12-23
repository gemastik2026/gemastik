"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { setInstitutionStatus } from "@/app/(management)/platform/actions";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import type { CursorPageItem } from "@/lib/institutions/queries";
import { t } from "@/lib/i18n";

export function InstitutionStatusAction({ institution }: { institution: CursorPageItem }) {
  const [isPending, startTransition] = useTransition();
  const nextStatus = institution.status === "active" ? "inactive" : "active";
  const verb = nextStatus === "inactive" ? "Nonaktifkan" : "Aktifkan";

  function update() {
    const formData = new FormData();
    formData.set("institutionId", institution.id);
    formData.set("status", nextStatus);
    startTransition(async () => {
      const result = await setInstitutionStatus(formData);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Status ${institution.name} diperbarui.`);
    });
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button disabled={isPending} size="sm" variant="outline" />}>
        {verb} {institution.name}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{verb} instansi?</AlertDialogTitle>
          <AlertDialogDescription>
            {nextStatus === "inactive"
              ? `Data tenant ${institution.name} tetap tersimpan, tetapi akses workspace dihentikan.`
              : `Akses workspace ${institution.name} akan diaktifkan kembali.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("ui.batal.1433539c")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={update}
            variant={nextStatus === "inactive" ? "destructive" : "default"}
          >
            {verb}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
