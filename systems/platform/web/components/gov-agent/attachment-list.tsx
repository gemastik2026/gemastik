"use client";

import type { ClientAttachment } from "./types";
import { AttachmentCard } from "./attachment-card";

type AttachmentListProps = {
  attachments: ClientAttachment[];
  onCancel: (clientId: string) => void;
  onDelete: (clientId: string) => void;
  onRetry: (clientId: string) => void;
};

export function AttachmentList({
  attachments,
  onCancel,
  onDelete,
  onRetry,
}: AttachmentListProps) {
  if (attachments.length === 0) return null;

  return (
    <div className="attachment-list" data-testid="attachment-list">
      {attachments.map((att) => (
        <AttachmentCard
          key={att.clientId}
          attachment={att}
          onCancel={onCancel}
          onDelete={onDelete}
          onRetry={onRetry}
        />
      ))}
    </div>
  );
}
