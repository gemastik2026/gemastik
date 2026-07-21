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
import { sanitizePastedText, textSourceSchema, urlSourceSchema, validateKnowledgeFile } from "@/lib/knowledge/schema";

export type AddSourceInput =
  | { kind: "file"; title: string; file: File }
  | { kind: "text"; title: string; text: string }
  | { kind: "url"; title: string; url: string };

export function AddSourceForm({ onSubmit, status, allowDelete = false, onDelete }: {
  onSubmit: (input: AddSourceInput) => Promise<unknown> | unknown;
  status?: VisibleStatus;
  allowDelete?: boolean;
  onDelete?: () => Promise<unknown> | unknown;
}) {
  const [kind, setKind] = useState<AddSourceInput["kind"]>("file");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const title = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const url = useRef<HTMLInputElement>(null);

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
    } else {
      const parsed = urlSourceSchema.safeParse({ title: currentTitle, url: url.current?.value ?? "" });
      if (!parsed.success) setError(parsed.error.issues[0]?.message ?? "URL sumber tidak valid.");
      else payload = { kind, ...parsed.data, url: new URL(parsed.data.url).toString() };
    }
    if (!payload) return;
    setError("");
    startTransition(async () => {
      try { await onSubmit(payload!); } catch { setError("Sumber tidak dapat ditambahkan."); }
    });
  }

  return <div className="flex flex-col gap-4">
    {status && <p className="text-sm">Status: <StatusBadge status={status} /></p>}
    <Tabs value={kind} onValueChange={(next) => { setKind(next as AddSourceInput["kind"]); setError(""); }}>
      <TabsList><TabsTrigger value="file">File</TabsTrigger><TabsTrigger value="text">Teks</TabsTrigger><TabsTrigger value="url">URL</TabsTrigger></TabsList>
      <div className="space-y-3">
        <div className="space-y-2"><Label htmlFor="knowledge-title">Judul sumber</Label><Input id="knowledge-title" ref={title} /></div>
        <TabsContent value="file" className="space-y-2"><Label htmlFor="knowledge-file">File sumber</Label><Input id="knowledge-file" ref={file} type="file" accept=".pdf,.md,.markdown,.txt" onChange={() => { const selected = file.current?.files?.[0]; const validation = selected && validateKnowledgeFile(selected); setError(validation && !validation.ok ? validation.error : ""); }} /><p className="text-sm text-muted-foreground">Maksimal 20 MB. Format: PDF, Markdown, atau TXT.</p></TabsContent>
        <TabsContent value="text" className="space-y-2"><Label htmlFor="knowledge-text">Isi sumber</Label><Textarea id="knowledge-text" ref={text} rows={8} /></TabsContent>
        <TabsContent value="url" className="space-y-2"><Label htmlFor="knowledge-url">URL sumber</Label><Input id="knowledge-url" ref={url} type="url" placeholder="https://contoh.go.id/sop" /></TabsContent>
      </div>
    </Tabs>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2"><Button disabled={pending} onClick={submit}>{pending ? "Menambahkan…" : "Tambahkan sumber"}</Button>
      {allowDelete && <AlertDialog><AlertDialogTrigger render={<Button variant="destructive" disabled={pending} />}>Hapus sumber</AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Hapus sumber?</AlertDialogTitle><AlertDialogDescription>Sumber langsung tidak lagi dipakai untuk pencarian. Revisi dan pekerjaan yang belum selesai akan ditandai gagal.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Batal</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => onDelete?.()}>Hapus sumber</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>}
    </div>
  </div>;
}
