"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  KNOWLEDGE_UPLOAD_ACCEPT,
  validateKnowledgeFile,
  validateKnowledgeBatch,
} from "@/lib/knowledge/schema";
import type { KnowledgeBatchResult } from "@/lib/knowledge/types";

export function UploadBatch({ onSubmit }: { onSubmit: (files: File[]) => Promise<KnowledgeBatchResult> }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [perFileErrors, setPerFileErrors] = useState<Array<{ name: string; error: string }>>([]);
  const [result, setResult] = useState<KnowledgeBatchResult | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function handleFileChange() {
    const files = fileRef.current?.files;
    if (!files || files.length === 0) return;
    const fileArray = Array.from(files);
    const validation = validateKnowledgeBatch(fileArray);
    if (!validation.ok) {
      setError(validation.error);
      setPerFileErrors(validation.errors ?? []);
    } else {
      setError("");
      setPerFileErrors([]);
    }
  }

  function submit() {
    const files = fileRef.current?.files;
    if (!files || files.length === 0) {
      setError("Pilih minimal 1 file.");
      return;
    }
    const fileArray = Array.from(files);
    const validation = validateKnowledgeBatch(fileArray);
    if (!validation.ok) {
      setError(validation.error);
      setPerFileErrors(validation.errors ?? []);
      return;
    }
    setError("");
    startTransition(async () => {
      try {
        const batchResult = await onSubmit(fileArray);
        setResult(batchResult);
        if (fileRef.current) fileRef.current.value = "";
      } catch {
        setError("Batch tidak dapat diproses.");
      }
    });
  }

  if (result) {
    const successCount = result.files.filter(f => f.sourceId).length;
    const errorCount = result.files.filter(f => f.error).length;
    return <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {successCount} file berhasil diunggah. {errorCount > 0 && `${errorCount} file gagal.`}
      </p>
      {result.batchId && (
        <p className="text-sm">ID batch: <code className="rounded bg-muted px-1 py-0.5">{result.batchId}</code></p>
      )}
      {result.files.filter(f => f.error).map(f => (
        <p key={f.name} className="text-sm text-destructive">{f.name}: {f.error}</p>
      ))}
      <Button variant="outline" onClick={() => setResult(null)}>Unggah lagi</Button>
    </div>;
  }

  return <div className="flex flex-col gap-4">
    <div className="space-y-2">
      <Label htmlFor="batch-files">File sumber</Label>
      <Input
        id="batch-files"
        ref={fileRef}
        type="file"
        multiple
        accept={KNOWLEDGE_UPLOAD_ACCEPT}
        onChange={handleFileChange}
        disabled={pending}
      />
      <p className="text-sm text-muted-foreground">
        Maksimal 20 file, masing-masing maksimal 20 MB, total maksimal 100 MB.
        Format: PDF, TXT, Markdown, HTML, PNG, JPG, WEBP, DOCX, XLSX, PPTX.
      </p>
    </div>
    {perFileErrors.length > 0 && (
      <div className="space-y-1">
        {perFileErrors.map(pe => (
          <p key={pe.name} className="text-sm text-destructive">{pe.name}: {pe.error}</p>
        ))}
      </div>
    )}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button disabled={pending} onClick={submit}>
      {pending ? "Mengunggah…" : "Unggah batch"}
    </Button>
  </div>;
}
