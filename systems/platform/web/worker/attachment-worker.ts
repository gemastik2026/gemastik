import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { decryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";
import type { AttachmentAad } from "@/lib/gov-agent/attachments/crypto";
import type { AttachmentState } from "@/lib/gov-agent/attachments/contracts";

const LEASE_SECONDS = 90;
const RENEW_INTERVAL_MS = 30_000;
const POLL_MS = 1_000;

type ClaimedJob = {
  id: string;
  attachment_id: string;
  job_kind: string;
};

type AttachmentRow = {
  id: string;
  conversation_id: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  state: string;
  byte_size: number;
  detected_mime: string | null;
  safe_failure_code: string | null;
};

export type DownloadFn = (path: string) => Promise<Uint8Array>;
export type ProcessFn = (input: {
  bytes: Uint8Array;
  mime: string;
  conversationId: string;
  attachmentId: string;
}) => Promise<{ status: "processing" | "ready" | "failed" }>;
export type MarkCompleteFn = (jobId: string) => Promise<void>;
export type MarkFailureFn = (jobId: string, code: string) => Promise<void>;

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Attachment processing failed";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RpcResult = { data: any; error: any };

function rpcResult(data: unknown, error: unknown): RpcResult {
  return { data, error };
}

export class AttachmentWorker {
  private stopping = false;
  private active: Promise<void> | undefined;
  readonly workerId: string;

  constructor(
    private adminDb: () => ReturnType<typeof createAdminSupabase>,
    private encryptKey: Uint8Array,
    private loadAttachment: (id: string) => Promise<AttachmentRow | null>,
    private downloadBytes: (path: string) => Promise<Uint8Array>,
    private processFn: ProcessFn,
    private markComplete?: MarkCompleteFn,
    private markFailure?: MarkFailureFn,
    workerId?: string,
  ) {
    this.workerId = workerId ?? `attachment-${process.pid}-${crypto.randomUUID()}`;
  }

  stop() { this.stopping = true; }

  async drain() { if (this.active) await this.active; }

  async run() {
    while (!this.stopping) {
      const supabase = this.adminDb();
      const { data, error } = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>)(
        "claim_attachment_job",
        { worker_id: this.workerId, lease_seconds: LEASE_SECONDS },
      );
      if (error) {
        console.error("attachment-worker claim failed", safeMessage(error));
        await this.wait(POLL_MS);
        continue;
      }
      const job = (data?.[0] ?? null) as ClaimedJob | null;
      if (!job) {
        await this.wait(POLL_MS);
        continue;
      }
      this.active = this.process(job).finally(() => { this.active = undefined; });
      await this.active;
    }
  }

  private wait(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  private async process(job: ClaimedJob) {
    const supabase = this.adminDb();
    const controller = new AbortController();
    let leaseLost = false;
    let plaintext: Uint8Array | null = null;
    let renewal: ReturnType<typeof setInterval> | undefined;

    const renew = async () => {
      const { data, error } = await (supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>)(
        "renew_attachment_job_lease",
        { job_id: job.id, worker_id: this.workerId, lease_seconds: LEASE_SECONDS },
      );
      if (error || data !== true) {
        leaseLost = true;
        controller.abort(new Error("Attachment job lease lost"));
      }
    };

    try {
      renewal = setInterval(() => { void renew(); }, RENEW_INTERVAL_MS);

      const attachment = await this.loadAttachment(job.attachment_id);
      if (!attachment) {
        throw Object.assign(new Error("ATTACHMENT_NOT_FOUND"), { code: "ATTACHMENT_NOT_FOUND" });
      }

      const ciphertext = await this.downloadBytes(attachment.object_ref);

      const aad: AttachmentAad = {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "original",
      };

      plaintext = decryptAttachmentObject(
        {
          ciphertext,
          iv: hexToBytes(attachment.object_iv),
          authenticationTag: hexToBytes(attachment.object_authentication_tag),
        },
        this.encryptKey,
        aad,
      );

      if (controller.signal.aborted || leaseLost) {
        throw Object.assign(new Error("LEASE_LOST"), { code: "LEASE_LOST" });
      }

      const result = await this.processFn({
        bytes: plaintext,
        mime: attachment.detected_mime ?? "application/octet-stream",
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
      });

      const isSuccess = result.status === "ready" || result.status === "processing";

      await supabase
        .from("agent_attachments")
        .update({
          state: (isSuccess ? "ready" : "failed") as unknown as AttachmentState,
          safe_failure_code: isSuccess ? null : "PROCESSING_FAILED",
        })
        .eq("id", attachment.id);

      if (isSuccess) {
        if (this.markComplete) await this.markComplete(job.id);
      } else {
        if (this.markFailure) await this.markFailure(job.id, "PROCESSING_FAILED");
      }
    } catch (error) {
      if (leaseLost) return;
      const code = (error as { code?: string }).code ?? "PROCESSING_FAILED";
      console.error("attachment-worker processing failed", JSON.stringify({
        jobId: job.id,
        code,
        message: safeMessage(error),
      }));
      await supabase
        .from("agent_attachments")
        .update({ state: "failed" as unknown as AttachmentState, safe_failure_code: code })
        .eq("id", job.attachment_id);
      if (this.markFailure) await this.markFailure(job.id, code);
    } finally {
      if (renewal) clearInterval(renewal);
      if (plaintext) {
        plaintext.fill(0);
        plaintext = null;
      }
    }
  }
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}
