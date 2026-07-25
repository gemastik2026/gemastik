"use client";

import { FileText, FileImage, FileSpreadsheet, File, X, RefreshCw, Ban } from "lucide-react";
import type { ClientAttachment } from "./types";

type AttachmentCardProps = {
  attachment: ClientAttachment;
  onCancel: (clientId: string) => void;
  onDelete: (clientId: string) => void;
  onRetry: (clientId: string) => void;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMime(mime: string): string {
  if (mime.startsWith("application/pdf")) return "PDF";
  if (mime.includes("word") || mime.includes("document")) return "DOC";
  if (mime.includes("spreadsheet") || mime.includes("excel") || mime.includes("xlsx")) return "XLS";
  if (mime.includes("presentation") || mime.includes("powerpoint") || mime.includes("pptx")) return "PPT";
  if (mime.startsWith("image/")) return "IMG";
  if (mime.startsWith("text/")) return "TXT";
  return "FILE";
}

function mimeIcon(mime: string) {
  const fmt = formatMime(mime);
  if (fmt === "PDF" || fmt === "DOC") return <FileText size={18} />;
  if (fmt === "XLS" || fmt === "PPT") return <FileSpreadsheet size={18} />;
  if (fmt === "IMG") return <FileImage size={18} />;
  return <File size={18} />;
}

export function AttachmentCard({
  attachment,
  onCancel,
  onDelete,
  onRetry,
}: AttachmentCardProps) {
  const { file, status, progress, error } = attachment;
  const fmt = formatMime(file.type);

  return (
    <div
      className={`attachment-card attachment-card--${status}`}
      data-testid={`attachment-${attachment.clientId}`}
    >
      <div className={`attachment-card__icon attachment-card__icon--${fmt.toLowerCase()}`}>
        {mimeIcon(file.type)}
      </div>
      <div className="attachment-card__info">
        <div className="attachment-card__name" title={file.name}>{file.name}</div>
        <div className="attachment-card__meta">
          {fmt} · {formatSize(file.size)}
        </div>
      </div>
      <div className="attachment-card__status">
        {status === "uploading" && (
          <div className="attachment-card__progress">
            <div
              className="attachment-card__progress-bar"
              style={{ width: `${progress}%` }}
            />
            <span className="attachment-card__progress-text">{progress}%</span>
          </div>
        )}
        {status === "finalizing" && <span className="attachment-card__status-text">Memproses…</span>}
        {status === "ready" && <span className="attachment-card__status-text attachment-card__status-text--ready">Siap</span>}
        {status === "failed" && (
          <span className="attachment-card__status-text attachment-card__status-text--failed">
            {error ?? "Gagal"}
          </span>
        )}
      </div>
      <div className="attachment-card__actions">
        {status === "uploading" && (
          <button
            type="button"
            className="attachment-card__action"
            aria-label="Batalkan unggahan"
            onClick={() => onCancel(attachment.clientId)}
          >
            <Ban size={16} />
          </button>
        )}
        {status === "ready" && (
          <button
            type="button"
            className="attachment-card__action"
            aria-label="Hapus berkas"
            onClick={() => onDelete(attachment.clientId)}
          >
            <X size={16} />
          </button>
        )}
        {status === "failed" && (
          <>
            <button
              type="button"
              className="attachment-card__action"
              aria-label="Coba lagi"
              onClick={() => onRetry(attachment.clientId)}
            >
              <RefreshCw size={16} />
            </button>
            <button
              type="button"
              className="attachment-card__action"
              aria-label="Hapus berkas"
              onClick={() => onDelete(attachment.clientId)}
            >
              <X size={16} />
            </button>
          </>
        )}
        {status === "deleting" && <span className="attachment-card__status-text">Menghapus…</span>}
      </div>
    </div>
  );
}
