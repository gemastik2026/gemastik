"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { setMemberStatus } from "@/app/(management)/platform/actions";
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
import type { PlatformInstitutionDetail } from "@/lib/institutions/service";
import { t } from "@/lib/i18n";

function MemberStatusAction({
  institutionId,
  member,
}: {
  institutionId: string;
  member: PlatformInstitutionDetail["members"][number];
}) {
  const [isPending, startTransition] = useTransition();
  const nextStatus = member.status === "active" ? "inactive" : "active";
  const verb = nextStatus === "inactive" ? "Nonaktifkan" : "Aktifkan";
  const name = member.displayName ?? member.email;

  function update() {
    const formData = new FormData();
    formData.set("institutionId", institutionId);
    formData.set("memberId", member.id);
    formData.set("status", nextStatus);
    startTransition(async () => {
      const result = await setMemberStatus(formData);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(`Status ${name} diperbarui.`);
    });
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button disabled={isPending} size="sm" variant="outline" />}>
        {verb} {name}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{verb} admin instansi?</AlertDialogTitle>
          <AlertDialogDescription>
            {t("ui.akun-dan-data-tenant-tetap-tersi.4dfb8d7b")}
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

export function MemberTable({
  institutionId,
  members,
}: {
  institutionId: string;
  members: PlatformInstitutionDetail["members"];
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("ui.admin.4e7afebc")}</TableHead>
          <TableHead>{t("ui.email.84add5b2")}</TableHead>
          <TableHead>{t("ui.status.bae7d5be")}</TableHead>
          <TableHead>{t("ui.aksi.60ad46d8")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {members.map((member) => (
          <TableRow key={member.id}>
            <TableCell className="font-medium">{member.displayName ?? "Belum diatur"}</TableCell>
            <TableCell>{member.email}</TableCell>
            <TableCell>
              <StatusBadge status={member.status} />
            </TableCell>
            <TableCell>
              <MemberStatusAction institutionId={institutionId} member={member} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
