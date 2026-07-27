"use client";

import { useRef, useState, useTransition } from "react";
import { StatusBadge, type VisibleStatus } from "@/components/admin/status-badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { sanitizePastedText, textSourceSchema, validateKnowledgeFile } from "@/lib/knowledge/schema";
import { UploadBatch } from "@/components/knowledge/upload-batch";
import type { KnowledgeBatchResult } from "@/lib/knowledge/types";

export type AddSourceInput =
  | { kind: "file"; title: string; file: File }
  | { kind: "text"; title: string; text: string };

export function AddSourceForm({ onSubmit, onBatchSubmit, status, allowDelete = false, onDelete }: {
  onSubmit: (input: AddSourceInput) => Promise<unknown> | unknown;
  onBatchSubmit?: (files: File[]) => Promise<KnowledgeBatchResult>;
  status?: VisibleStatus;
  allowDelete?: boolean;
  onDelete?: () => Promise<unknown> | unknown;
}) {
  const [kind, setKind] = useState<AddSourceInput["kind"] | "batch">("file");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const title = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);

  function submit() {
    const currentTitle = title.current?.value ?? "";
    let payload: AddSourceInput | null = null;
    if (kind === "file") {
      const selected = file.current?.files?.[0];
      if (!selected) setError("Pilih file sumber terlebih dahulu.");
      else {
        const validation = validateKnowledgeFile(selected);
        if (!validation.ok) setError(validation.error);
        else payload = { kind, title: currentTitle, file: selected };
      }
    } else if (kind === "text") {
      const parsed = textSourceSchema.safeParse({ title: currentTitle, text: text.current?.value ?? "" });
      if (!parsed.success) setError(parsed.error.issues[0]?.message ?? "Isi sumber tidak valid.");
      else payload = { kind, ...parsed.data, text: sanitizePastedText(parsed.data.text) };
    }
    if (!payload) return;
    setError("");
    startTransition(async () => {
      try { await onSubmit(payload!); } catch { setError("Sumber tidak dapat ditambahkan."); }
    });
  }

  return <div className="flex flex-col gap-4">
    {status && <p className="text-sm">Status: <StatusBadge status={status} /></p>}
    <Tabs value={kind} onValueChange={(next) => { setKind(next as typeof kind); setError(""); }}>
      <TabsList><TabsTrigger value="file">File</TabsTrigger><TabsTrigger value="batch">Batch</TabsTrigger><TabsTrigger value="text">Teks</TabsTrigger></TabsList>
      <div className="space-y-3">
        <div className="space-y-2"><Label htmlFor="knowledge-title">Judul sumber</Label><Input id="knowledge-title" ref={title} /></div>
        <TabsContent value="file" className="space-y-2"><Label htmlFor="knowledge-file">File sumber</Label><Input id="knowledge-file" ref={file} type="file" accept=".pdf,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx" onChange={() => { const selected = file.current?.files?.[0]; const validation = selected && validateKnowledgeFile(selected); setError(validation && !validation.ok ? validation.error : ""); }} /><p className="text-sm text-muted-foreground">Maksimal 20 MB. Format: PDF, TXT, Markdown, HTML, PNG, JPG, WEBP, DOCX, XLSX, PPTX.</p></TabsContent>
        <TabsContent value="batch" className="space-y-2">
          {onBatchSubmit && <UploadBatch onSubmit={onBatchSubmit} />}
        </TabsContent>
        <TabsContent value="text" className="space-y-2"><Label htmlFor="knowledge-text">Isi sumber</Label><Textarea id="knowledge-text" ref={text} rows={8} /></TabsContent>
      </div>
    </Tabs>
    {kind !== "batch" && <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2"><Button disabled={pending} onClick={submit}>{pending ? "Menambahkan…" : "Tambahkan sumber"}</Button>
        {allowDelete && <AlertDialog><AlertDialogTrigger render={<Button variant="destructive" disabled={pending} />}>Hapus sumber</AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Hapus sumber?</AlertDialogTitle><AlertDialogDescription>Sumber langsung tidak lagi dipakai untuk pencarian dan pekerjaan yang belum selesai akan dihentikan.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Batal</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => onDelete?.()}>Hapus sumber</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>}
      </div>
    </>}
  </div>;
}
