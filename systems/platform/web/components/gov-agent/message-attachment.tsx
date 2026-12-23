"use client";

import { FileImage, FileSpreadsheet, FileText, File as FileIcon } from "lucide-react";
import type { ConversationAttachmentSummary } from "@/lib/gov-agent/contracts";
import { t } from "@/lib/i18n";

type MessageAttachmentProps = {
  attachment: ConversationAttachmentSummary;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentIcon(mime: string) {
  if (mime.startsWith("image/")) return <FileImage aria-hidden="true" size={18} />;
  if (mime.includes("spreadsheet") || mime.includes("excel")) {
    return <FileSpreadsheet aria-hidden="true" size={18} />;
  }
  if (mime.includes("word") || mime.includes("document") || mime === "application/pdf") {
    return <FileText aria-hidden="true" size={18} />;
  }
  return <FileIcon aria-hidden="true" size={18} />;
}

export function MessageAttachment({ attachment }: MessageAttachmentProps) {
  return (
    <div className="message-attachment" data-testid={`message-attachment-${attachment.id}`}>
      <span className="message-attachment__icon">{attachmentIcon(attachment.detectedMime)}</span>
      <span className="message-attachment__info">
        <span className="message-attachment__name" title={attachment.displayName}>
          {attachment.displayName}
        </span>
        <span className="message-attachment__meta">
          {t("ui.document.11c1dfd6")}
          {formatSize(attachment.byteSize)}
        </span>
      </span>
    </div>
  );
}
