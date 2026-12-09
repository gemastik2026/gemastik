"use client";

import { useCallback, useRef, useState } from "react";
import { AlertCircleIcon, FileUpIcon, LoaderCircle, UploadIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { SkillWorkingFile, SkillValidationResult } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";

type ImportPreview = {
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  rootChecksum: string;
  validation: SkillValidationResult;
};

export function UploadSurface({
  onInspect,
  onApply,
}: {
  onInspect: (formData: FormData) => Promise<ManagementActionResult<ImportPreview>>;
  onApply: (importData: ImportPreview) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const inspectFile = useCallback(
    async (file: File) => {
      setBusy(true);
      setError(null);
      setPreview(null);

      const formData = new FormData();
      formData.set("package", file);

      try {
        const result = await onInspect(formData);
        if (result.status === "success") {
          setPreview(result.data);
        } else {
          setError(result.message);
        }
      } catch {
        setError("Gagal memeriksa paket skill.");
      } finally {
        setBusy(false);
      }
    },
    [onInspect],
  );

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) void inspectFile(file);
      e.target.value = "";
    },
    [inspectFile],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer.files.item(0);
      if (file) void inspectFile(file);
    },
    [inspectFile],
  );

  const handleApply = useCallback(() => {
    if (!preview) return;
    onApply(preview);
    setPreview(null);
  }, [preview, onApply]);

  const totalBytes = preview ? preview.files.reduce((sum, f) => sum + f.byteSize, 0) : 0;

  return (
    <div className="rounded-lg border border-border p-4">
      <h3 className="text-sm font-medium mb-3">Impor Paket Skill</h3>

      <input
        ref={fileInputRef}
        type="file"
        accept="text/markdown,.zip,.skill"
        className="hidden"
        onChange={handleFileChange}
        aria-label="Pilih file paket skill"
      />

      <div
        role="button"
        tabIndex={0}
        aria-label="Unggah paket skill"
        className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed p-6 text-center text-sm transition-colors ${
          dragOver
            ? "border-primary bg-primary/5"
            : "border-muted-foreground/25 hover:border-muted-foreground/50"
        }`}
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => {
          setDragOver(false);
        }}
        onDrop={handleDrop}
      >
        {busy ? (
          <LoaderCircle aria-hidden="true" className="h-8 w-8 animate-spin text-muted-foreground" />
        ) : (
          <UploadIcon aria-hidden="true" className="h-8 w-8 text-muted-foreground" />
        )}
        <span>{busy ? "Memeriksa paket..." : "Pilih SKILL.md, .zip, atau .skill"}</span>
        <span className="text-xs text-muted-foreground">atau seret ke sini</span>
      </div>

      {error ? (
        <Alert variant="destructive" className="mt-3">
          <AlertCircleIcon />
          <AlertTitle>Gagal mengimpor</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {preview ? (
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">Pratinjau Impor</span>
            <span className="text-muted-foreground">
              {preview.files.length} berkas &middot; {formatBytes(totalBytes)}
            </span>
          </div>
          <span className="text-xs text-muted-foreground">
            {preview.kind === "entrypoint"
              ? "Impor entrypoint (file pendamping dipertahankan)"
              : "Impor paket ZIP (semua file akan diganti)"}
          </span>

          {preview.validation.warnings.length > 0 ? (
            <Alert variant="default">
              <AlertCircleIcon />
              <AlertTitle>Peringatan</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {preview.validation.warnings.map((w, i) => (
                    <li key={i}>{w.message}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="max-h-48 overflow-y-auto rounded-md border border-border text-sm">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Path</th>
                  <th className="px-3 py-2 font-medium">Tipe</th>
                  <th className="px-3 py-2 font-medium text-right">Ukuran</th>
                </tr>
              </thead>
              <tbody>
                {preview.files.map((file) => (
                  <tr key={file.path} className="border-b border-border last:border-0">
                    <td className="px-3 py-1.5 font-mono text-xs">{file.path}</td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">
                      {file.isText ? "Teks" : "Biner"}
                    </td>
                    <td className="px-3 py-1.5 text-right text-xs text-muted-foreground">
                      {formatBytes(file.byteSize)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {preview.validation.errors.length > 0 ? (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Error Validasi</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {preview.validation.errors.map((e, i) => (
                    <li key={i}>
                      {e.path ? `${e.path}: ` : ""}
                      {e.message}
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          <Button
            type="button"
            className="w-full"
            onClick={handleApply}
            disabled={preview.validation.status === "invalid"}
          >
            <FileUpIcon />
            Terapkan hasil impor
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function formatBytes(bytes: number) {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${String(parseFloat((bytes / Math.pow(k, i)).toFixed(1)))} ${sizes[i]}`;
}
