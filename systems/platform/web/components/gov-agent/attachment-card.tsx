"use client";

import {
  FileText,
  FileImage,
  FileSpreadsheet,
  File,
  X,
  RefreshCw,
  Ban,
  LoaderCircle,
} from "lucide-react";
import type { ClientAttachment } from "./types";
import { t } from "@/lib/i18n";

type AttachmentCardProps = {
  attachment: ClientAttachment;
  onCancel: (clientId: string) => void;
  onDelete: (clientId: string) => void;
  onRetry: (clientId: string) => void;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMime(mime: string): string {
  if (mime.startsWith("application/pdf")) return "PDF";
  if (mime.includes("word") || mime.includes("document")) return "DOC";
  if (mime.includes("spreadsheet") || mime.includes("excel") || mime.includes("xlsx")) return "XLS";
  if (mime.includes("presentation") || mime.includes("powerpoint") || mime.includes("pptx"))
    return "PPT";
  if (mime === "text/csv") return "CSV";
  if (mime === "text/markdown" || mime === "text/x-markdown") return "MD";
  if (mime === "text/html") return "HTML";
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

function contextLabel(attachment: ClientAttachment): string {
  if (attachment.uploadStatus !== "ready") return "";
  const fmt = formatMime(attachment.file.type);
  if (fmt === "IMG" || fmt === "CSV" || fmt === "MD" || fmt === "HTML" || fmt === "TXT") {
    return "Siap dibaca dan dikirim";
  }
  if (attachment.contextStatus === "ready") return "Siap dibaca dan dikirim";
  if (attachment.contextStatus === "pending") return "Memproses dokumen…";
  if (attachment.contextStatus === "failed") return "Gagal memproses; coba lagi";
  return "Siap dikirim";
}

export function AttachmentCard({ attachment, onCancel, onDelete, onRetry }: AttachmentCardProps) {
  const { file, uploadStatus, contextStatus, progress, error } = attachment;
  const fmt = formatMime(file.type);
  const isUploadProcessing = ["pending", "uploading", "finalizing"].includes(uploadStatus);
  const isContextProcessing = uploadStatus === "ready" && contextStatus === "pending";
  const isProcessing = isUploadProcessing || isContextProcessing;
  const isContextFailure = contextStatus === "failed";
  const canRetry = uploadStatus === "failed" || (uploadStatus === "ready" && isContextFailure);

  return (
    <div
      className={`attachment-card attachment-card--${uploadStatus}`}
      data-testid={`attachment-${attachment.clientId}`}
    >
      <div className={`attachment-card__icon attachment-card__icon--${fmt.toLowerCase()}`}>
        {mimeIcon(file.type)}
      </div>
      <div className="attachment-card__info">
        <div className="attachment-card__name" title={file.name}>
          {file.name}
        </div>
        <div className="attachment-card__meta">
          {fmt} · {formatSize(file.size)}
          {uploadStatus === "ready" && (
            <span className="attachment-card__context-label">
              {" · "}
              {contextLabel(attachment)}
            </span>
          )}
        </div>
      </div>
      <div className="attachment-card__status">
        {uploadStatus === "uploading" && (
          <div className="attachment-card__progress">
            <div
              className="attachment-card__progress-bar"
              style={{ width: `${String(progress)}%` }}
            />
            <span className="attachment-card__progress-text">{progress}%</span>
          </div>
        )}
        {isProcessing && (
          <span className="attachment-card__spinner" role="status" aria-label="Memproses berkas">
            <LoaderCircle aria-hidden="true" size={16} />
          </span>
        )}
        {!isProcessing && uploadStatus === "ready" && !isContextFailure && (
          <span className="attachment-card__status-text attachment-card__status-text--ready">
            {t("ui.siap.791fdbfc")}
          </span>
        )}
        {!isProcessing && (uploadStatus === "failed" || isContextFailure) && (
          <span className="attachment-card__status-text attachment-card__status-text--failed">
            {error ?? "Gagal"}
          </span>
        )}
      </div>
      <div className="attachment-card__actions">
        {uploadStatus === "uploading" && (
          <button
            type="button"
            className="attachment-card__action"
            aria-label="Batalkan unggahan"
            onClick={() => {
              onCancel(attachment.clientId);
            }}
          >
            <Ban size={16} />
          </button>
        )}
        {uploadStatus === "ready" && (
          <button
            type="button"
            className="attachment-card__action"
            aria-label="Hapus berkas"
            onClick={() => {
              onDelete(attachment.clientId);
            }}
          >
            <X size={16} />
          </button>
        )}
        {canRetry && (
          <>
            <button
              type="button"
              className="attachment-card__action"
              aria-label="Coba lagi"
              onClick={() => {
                onRetry(attachment.clientId);
              }}
            >
              <RefreshCw size={16} />
            </button>
            <button
              type="button"
              className="attachment-card__action"
              aria-label="Hapus berkas"
              onClick={() => {
                onDelete(attachment.clientId);
              }}
            >
              <X size={16} />
            </button>
          </>
        )}
        {uploadStatus === "deleting" && (
          <span className="attachment-card__status-text">{t("ui.menghapus.99906e15")}</span>
        )}
      </div>
    </div>
  );
}
