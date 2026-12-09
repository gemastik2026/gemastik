"use client";

import Link from "next/link";
import { useTransition } from "react";
import { toast } from "sonner";
import { setInstitutionStatus } from "@/app/(management)/platform/actions";
import { StatusBadge } from "@/components/admin/status-badge";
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
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PlatformInstitutionListItem } from "@/lib/institutions/service";

function InstitutionStatusAction({ institution }: { institution: PlatformInstitutionListItem }) {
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
          <AlertDialogCancel>Batal</AlertDialogCancel>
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

export function InstitutionTable({
  institutions,
}: {
  institutions: PlatformInstitutionListItem[];
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Instansi</TableHead>
          <TableHead>Slug</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Aksi</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {institutions.map((institution) => (
          <TableRow key={institution.id}>
            <TableCell className="font-medium">
              <Link
                className="underline underline-offset-4"
                href={`/platform/institutions/${institution.id}`}
              >
                {institution.name}
              </Link>
            </TableCell>
            <TableCell>{institution.slug}</TableCell>
            <TableCell>
              <StatusBadge status={institution.status} />
            </TableCell>
            <TableCell>
              <InstitutionStatusAction institution={institution} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
