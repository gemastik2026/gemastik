"use client";

import { useState, useTransition } from "react";
import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { PublishedVersion } from "@/lib/publication/types";

type RollbackDialogProps = {
  version: PublishedVersion;
  onRollback: (versionId: string) => Promise<unknown>;
};

export function RollbackDialog({ version, onRollback }: RollbackDialogProps) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function rollback() {
    setError(null);
    startTransition(async () => {
      try {
        await onRollback(version.id);
        setOpen(false);
      } catch {
        setError("Rollback gagal. Versi aktif tidak berubah; muat ulang status sebelum mencoba lagi.");
      }
    });
  }

  return <AlertDialog open={open} onOpenChange={(nextOpen) => { setOpen(nextOpen); if (!nextOpen) setError(null); }}>
    <AlertDialogTrigger render={<Button variant="outline" size="sm" />}>
      Aktifkan kembali versi {version.number}
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogMedia><AlertTriangle aria-hidden="true" /></AlertDialogMedia>
        <AlertDialogTitle>Aktifkan kembali versi {version.number}?</AlertDialogTitle>
        <AlertDialogDescription>
          Snapshot ini akan menjadi versi aktif. Versi yang lebih baru tetap tersimpan dan dapat dibandingkan atau diaktifkan kembali.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {error ? <Alert role="alert" variant="destructive"><AlertTitle>Rollback gagal</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      <AlertDialogFooter>
        <AlertDialogCancel>Batal</AlertDialogCancel>
        <AlertDialogAction type="button" onClick={rollback} disabled={pending}>{pending ? "Mengaktifkan…" : "Konfirmasi rollback"}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
