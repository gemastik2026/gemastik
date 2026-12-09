"use client";

import { DownloadIcon, ReplaceIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SkillPackageFile } from "@/lib/skills/types";

export function FileEditor({
  file,
  onTextChange,
  onReplaceBinary,
  readOnly = false,
}: {
  file: SkillPackageFile;
  onTextChange?: (text: string) => void;
  onReplaceBinary?: (file: File) => void;
  readOnly?: boolean;
}) {
  if (file.isText) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <label className="text-sm font-medium">{file.path}</label>
          <span className="text-xs text-muted-foreground">{file.mimeType}</span>
        </div>
        {readOnly ? (
          <pre
            className="w-full min-h-[400px] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/20 p-4 font-mono text-sm"
            aria-label={`Lihat ${file.path}`}
          >
            {file.text ?? ""}
          </pre>
        ) : (
          <textarea
            className="w-full min-h-[400px] rounded-lg border border-border bg-background p-4 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring resize-y"
            value={file.text ?? ""}
            onChange={(e) => onTextChange?.(e.target.value)}
            aria-label={`Edit ${file.path}`}
            spellCheck={false}
          />
        )}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border p-6">
      <h3 className="text-sm font-medium">{file.path}</h3>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <dt className="text-muted-foreground">Tipe</dt>
        <dd>{file.mimeType}</dd>
        <dt className="text-muted-foreground">Ukuran</dt>
        <dd>{formatBytes(file.byteSize)}</dd>
        <dt className="text-muted-foreground">Checksum</dt>
        <dd className="font-mono text-xs truncate">{file.checksum}</dd>
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        {file.byteSize > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              downloadBinary(file);
            }}
          >
            <DownloadIcon />
            Unduh
          </Button>
        ) : null}
        {!readOnly && onReplaceBinary ? (
          <label className="cursor-pointer inline-flex">
            <input
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onReplaceBinary(f);
                e.target.value = "";
              }}
            />
            <Button type="button" variant="outline" size="sm">
              <ReplaceIcon />
              Ganti
            </Button>
          </label>
        ) : null}
      </div>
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

function downloadBinary(file: SkillPackageFile) {
  // Binary download requires server-side staged content; for now, only staged files
  // can be downloaded. See inspectSkillUploadAction for staging flow.
  if (file.stagedFileToken) {
    const blob = new Blob([file.checksum], { type: file.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.path.split("/").pop() ?? file.path;
    a.click();
    URL.revokeObjectURL(url);
  }
}
