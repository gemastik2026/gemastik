export type ClientAttachment = {
  clientId: string;
  file: File;
  uploadStatus: "pending" | "uploading" | "finalizing" | "ready" | "failed" | "deleting";
  contextStatus: "pending" | "ready" | "failed" | "unavailable";
  progress: number;
  attachmentId: string | null;
  uploadUrl: string | null;
  idempotencyKey: string;
  error: string | null;
};
