"use client";

import { useRef, useState, useTransition } from "react";
import { StatusBadge } from "@/components/admin/status-badge";

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { validateKnowledgeFile } from "@/lib/knowledge/schema";
import type { KnowledgeSourceDetail } from "@/lib/knowledge/types";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

const reviewableStatuses = new Set(["parsing", "awaiting_review", "rejected", "approved", "parse_failed"]);

export function SourceDetail({ source, onReindex, onReplace, onDelete }: {
  source: KnowledgeSourceDetail;
  onReindex: () => Promise<unknown>;
  onReplace: (file: File) => Promise<unknown>;
  onDelete: () => Promise<unknown>;
}) {
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const file = useRef<HTMLInputElement>(null);
  function run(task: () => Promise<unknown>) { setError(""); startTransition(async () => { try { await task(); } catch (caught) { setError(caught instanceof Error ? caught.message : "Tindakan tidak dapat diselesaikan."); } }); }
  return <div className="flex flex-col gap-5">
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-3 text-sm"><dt className="text-muted-foreground">Tipe</dt><dd>{source.kind}</dd><dt className="text-muted-foreground">Status</dt><dd><StatusBadge status={source.status} /></dd><dt className="text-muted-foreground">Diperbarui</dt><dd>{dateTimeFormatter.format(new Date(source.updatedAt))}</dd>{source.mimeType && <><dt className="text-muted-foreground">Format</dt><dd>{source.mimeType}</dd></>}{source.byteSize !== null && <><dt className="text-muted-foreground">Ukuran</dt><dd>{source.byteSize.toLocaleString("id-ID")} byte</dd></>}{source.sourceUrl && <><dt className="text-muted-foreground">URL</dt><dd className="break-all">{source.sourceUrl}</dd></>}</dl>
    {source.errorCode && <Alert variant="destructive"><AlertTitle>{source.errorCode}</AlertTitle><AlertDescription>{source.errorMessage ?? "Pemrosesan sumber gagal."}</AlertDescription></Alert>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="grid gap-4 border-t pt-5 md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-end">
      {reviewableStatuses.has(source.status) && (
        <a href={`${source.id}/review`}><Button variant="default">Review Hasil Parsing</Button></a>
      )}
      <Button variant="outline" disabled={pending || !source.isActive || source.status === "processing"} onClick={() => run(onReindex)}>{source.status === "processing" ? "Sedang diindeks" : "Indeks ulang"}</Button>
      {source.kind === "file" && <Field className="min-w-0 gap-1.5"><FieldLabel htmlFor="replacement-file">Ganti file</FieldLabel><div className="flex flex-col gap-2 sm:flex-row"><Input id="replacement-file" ref={file} type="file" accept=".pdf,.md,.markdown,.txt" /><Button className="sm:self-end" variant="outline" disabled={pending || !source.isActive} onClick={() => { const selected = file.current?.files?.[0]; if (!selected) return setError("Pilih file pengganti."); const valid = validateKnowledgeFile(selected); if (!valid.ok) return setError(valid.error); run(() => onReplace(selected)); }}>Ganti file</Button></div></Field>}
      <AlertDialog><AlertDialogTrigger render={<Button variant="destructive" disabled={pending || !source.isActive} />}>Hapus sumber</AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Hapus sumber?</AlertDialogTitle><AlertDialogDescription>Sumber akan berhenti dipakai untuk pencarian dan pekerjaan yang belum selesai dihentikan. Tindakan ini tidak menghapus catatan audit.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Batal</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={pending} onClick={() => run(onDelete)}>Hapus sumber</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </div>
  </div>;
}
