"use client";

import { useState, useTransition } from "react";
import { CheckCircle2, CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { PublishCheck } from "@/lib/publication/types";

type PublishChecklistProps = {
  agentName: string;
  checks: PublishCheck[];
  onPublish: () => Promise<unknown>;
};

export function PublishChecklist({ agentName, checks, onPublish }: PublishChecklistProps) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const blocked = checks.filter((check) => !check.passed);

  function publish() {
    startTransition(async () => {
      setError(null);
      try {
        await onPublish();
        setOpen(false);
      } catch {
        setError("Draft tidak dapat dipublikasikan. Periksa kembali status terbaru lalu coba lagi.");
      }
    });
  }

  return <section aria-labelledby="publish-checks-heading" className="flex flex-col gap-4">
    <div>
      <h2 id="publish-checks-heading" className="font-heading text-lg font-medium">Pemeriksaan publikasi</h2>
      <p className="text-sm text-muted-foreground">Semua pemeriksaan wajib lulus sebelum draft dapat dipublikasikan.</p>
    </div>
    <ul className="grid gap-2">
      {checks.map((item) => <li key={item.code} className="flex items-start gap-2 rounded-lg border p-3 text-sm">
        {item.passed
          ? <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-600" />
          : <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />}
        <span>{item.passed ? "Lulus" : "Terblokir"} — {item.message}</span>
      </li>)}
    </ul>
    {blocked.length > 0 ? <Alert role="status" aria-label="Publikasi diblokir" tabIndex={0} variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertTitle>Publikasi diblokir</AlertTitle>
      <AlertDescription>{blocked.map((item) => item.message).join(" ")}</AlertDescription>
    </Alert> : null}
    <Dialog open={open} onOpenChange={(nextOpen) => { setOpen(nextOpen); if (!nextOpen) setError(null); }}>
      <DialogTrigger render={<Button disabled={blocked.length > 0} />}>Publikasikan draft</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Publikasikan {agentName}?</DialogTitle>
          <DialogDescription>Publikasi membuat snapshot baru yang tidak dapat diubah dan langsung mengaktifkannya.</DialogDescription>
        </DialogHeader>
        {error ? <Alert role="alert" variant="destructive"><AlertTitle>Publikasi gagal</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
        <DialogFooter showCloseButton>
          <Button type="button" onClick={publish} disabled={pending}>{pending ? "Mempublikasikan…" : "Konfirmasi publikasi"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
