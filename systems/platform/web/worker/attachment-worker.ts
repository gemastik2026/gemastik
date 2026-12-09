import { Buffer } from "node:buffer";
import { createAdminSupabase } from "@/lib/supabase/admin-node";
import { decryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";
import { encryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";
import type { AttachmentAad } from "@/lib/gov-agent/attachments/crypto";
import { parseAttachment, type ParsedAttachment } from "@/lib/gov-agent/attachments/ai-plane";
import { serverEnv } from "@/lib/env";
import { LightRagClient } from "@/lib/lightrag/client";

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
  display_name: string;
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
  filename?: string;
  conversationId: string;
  attachmentId: string;
  signal?: AbortSignal;
}) => Promise<ParsedAttachment | { status: "processing" | "ready" | "failed" }>;
export type MarkCompleteFn = (jobId: string) => Promise<void>;
export type MarkFailureFn = (jobId: string, code: string) => Promise<void>;
export type UploadBytesFn = (path: string, bytes: Uint8Array) => Promise<void>;
export type CompleteArtifactFn = (input: {
  attachmentId: string;
  parseJobKey: string;
  parserVersion: string;
  encryptedArtifactRef: string;
  artifactIv: string;
  artifactAuthenticationTag: string;
  locationSummary: string;
}) => Promise<void>;
export type FailArtifactFn = (attachmentId: string, code: string) => Promise<void>;

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "Attachment processing failed";
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

type RpcResult = { data: unknown; error: unknown };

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
    private uploadBytes?: UploadBytesFn,
    private completeArtifact?: CompleteArtifactFn,
    private failArtifact?: FailArtifactFn,
  ) {
    this.workerId = workerId ?? `attachment-${String(process.pid)}-${crypto.randomUUID()}`;
  }

  stop() {
    this.stopping = true;
  }

  async drain() {
    if (this.active) await this.active;
  }

  async run() {
    while (!this.stopping) {
      const supabase = this.adminDb();
      const { data, error } = await (
        supabase.rpc as unknown as (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<RpcResult>
      )("claim_attachment_job", { worker_id: this.workerId, lease_seconds: LEASE_SECONDS });
      if (error) {
        console.error("attachment-worker claim failed", safeMessage(error));
        await this.wait(POLL_MS);
        continue;
      }
      const job = (data as ClaimedJob[] | null | undefined)?.[0] ?? null;
      if (!job) {
        await this.wait(POLL_MS);
        continue;
      }
      this.active = this.process(job).finally(() => {
        this.active = undefined;
      });
      await this.active;
    }
  }

  private wait(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  private async process(job: ClaimedJob) {
    const supabase = this.adminDb();
    const controller = new AbortController();
    let plaintext: Uint8Array | null = null;
    let parsedMarkdown: Uint8Array | null = null;
    let renewal: ReturnType<typeof setInterval> | undefined;

    const renew = async () => {
      const { data, error } = await (
        supabase.rpc as unknown as (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<RpcResult>
      )("renew_attachment_job_lease", {
        job_id: job.id,
        worker_id: this.workerId,
        lease_seconds: LEASE_SECONDS,
      });
      if (error || data !== true) {
        controller.abort(new Error("Attachment job lease lost"));
      }
    };

    try {
      renewal = setInterval(() => {
        void renew();
      }, RENEW_INTERVAL_MS);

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

      if (controller.signal.aborted) {
        throw Object.assign(new Error("LEASE_LOST"), { code: "LEASE_LOST" });
      }

      const parsed = await this.processFn({
        bytes: plaintext,
        mime: attachment.detected_mime ?? "application/octet-stream",
        filename: attachment.display_name,
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        signal: controller.signal,
      });
      // Legacy non-document jobs may still return a status-only result. They
      // retain the old job completion path while parse_document returns the
      // artifact payload above.
      if ("status" in parsed) {
        if (parsed.status === "ready") {
          if (!this.failArtifact && !this.completeArtifact) {
            const { error } = await supabase
              .from("agent_attachments")
              .update({
                state: "ready",
                safe_failure_code: null,
              })
              .eq("id", attachment.id);
            if (error) throw error;
          }
          if (this.markComplete) await this.markComplete(job.id);
          else await this.completeJob(supabase, job.id);
        } else {
          await this.failJob(
            supabase,
            job.id,
            job.attachment_id,
            parsed.status === "processing" ? "PROCESSING_TIMEOUT" : "PROCESSING_FAILED",
          );
        }
        return;
      }
      parsedMarkdown = parsed.markdown;
      const encryptedArtifact = encryptAttachmentObject(parsedMarkdown, this.encryptKey, {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "artifact",
      });
      const artifactPath = `artifacts/${attachment.conversation_id}/${attachment.id}/markdown`;
      const uploadBytes =
        this.uploadBytes ??
        (async (path: string, bytes: Uint8Array) => {
          const storage = (
            supabase as unknown as {
              storage?: {
                from: (bucket: string) => {
                  upload: (
                    path: string,
                    bytes: Uint8Array,
                    options: Record<string, unknown>,
                  ) => Promise<{ error: Error | null }>;
                };
              };
            }
          ).storage;
          if (!storage)
            throw Object.assign(new Error("Artifact storage is not configured"), {
              code: "STORAGE_UPLOAD_FAILED",
            });
          const { error } = await storage.from("attachments").upload(path, bytes, {
            contentType: "application/octet-stream",
            upsert: true,
          });
          if (error)
            throw Object.assign(new Error("Artifact storage upload failed"), {
              code: "STORAGE_UPLOAD_FAILED",
              cause: error,
            });
        });
      const completeArtifact =
        this.completeArtifact ??
        (async (artifact: Parameters<CompleteArtifactFn>[0]) => {
          const { error } = await supabase
            .from("agent_attachment_artifacts")
            .update({
              processing_state: "ready",
              parse_job_key: artifact.parseJobKey,
              parser_version: artifact.parserVersion,
              encrypted_artifact_ref: artifact.encryptedArtifactRef,
              artifact_iv: artifact.artifactIv,
              artifact_authentication_tag: artifact.artifactAuthenticationTag,
              location_summary: artifact.locationSummary,
              safe_failure_code: null,
            })
            .eq("attachment_id", artifact.attachmentId);
          if (error) throw error;
        });
      await uploadBytes(artifactPath, encryptedArtifact.ciphertext);
      await completeArtifact({
        attachmentId: attachment.id,
        parseJobKey: parsed.parseJobKey,
        parserVersion: parsed.parserVersion,
        encryptedArtifactRef: artifactPath,
        artifactIv: Buffer.from(encryptedArtifact.iv).toString("hex"),
        artifactAuthenticationTag: Buffer.from(encryptedArtifact.authenticationTag).toString("hex"),
        locationSummary: parsed.locationSummary,
      });
      if (this.markComplete) await this.markComplete(job.id);
      else await this.completeJob(supabase, job.id);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = (error as { code?: string }).code ?? "PROCESSING_FAILED";
      console.error(
        "attachment-worker processing failed",
        JSON.stringify({
          jobId: job.id,
          code,
          message: safeMessage(error),
        }),
      );
      try {
        if (this.failArtifact) await this.failArtifact(job.attachment_id, code);
        await this.failJob(supabase, job.id, job.attachment_id, code);
      } catch (reportError) {
        console.error("attachment-worker failure report failed", safeMessage(reportError));
      }
    } finally {
      if (renewal) clearInterval(renewal);
      if (plaintext) {
        plaintext.fill(0);
        plaintext = null;
      }
      if (parsedMarkdown) {
        parsedMarkdown.fill(0);
        parsedMarkdown = null;
      }
    }
  }

  private async completeJob(
    supabase: ReturnType<typeof createAdminSupabase>,
    jobId: string,
  ): Promise<void> {
    const { data, error } = await (
      supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>
    )("complete_attachment_job", {
      job_id: jobId,
      worker_id: this.workerId,
    });
    if (error || data !== true) {
      throw Object.assign(new Error("Attachment job completion rejected"), {
        code: "JOB_COMPLETION_FAILED",
      });
    }
  }

  private async failJob(
    supabase: ReturnType<typeof createAdminSupabase>,
    jobId: string,
    attachmentId: string,
    code: string,
  ): Promise<void> {
    if (this.markFailure) {
      await this.markFailure(jobId, code);
      return;
    }

    const { data, error } = await (
      supabase.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<RpcResult>
    )("fail_attachment_job", {
      job_id: jobId,
      worker_id: this.workerId,
      failure_code: code,
    });
    if (error || data !== true) {
      throw new Error("Attachment job failure report rejected");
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

function productionWorker(): AttachmentWorker {
  const env = serverEnv();
  const attachmentKey = new Uint8Array(Buffer.from(env.GOV_AGENT_ATTACHMENT_KEY, "base64"));
  const lightRagClient = new LightRagClient({
    baseUrl: env.LIGHTRAG_ADAPTER_URL,
    token: env.LIGHTRAG_SERVICE_TOKEN,
    signingSecret: env.LIGHTRAG_SIGNING_SECRET,
    timeoutMs: 120_000,
  });

  return new AttachmentWorker(
    createAdminSupabase,
    attachmentKey,
    async (attachmentId) => {
      const db = createAdminSupabase();
      const { data, error } = await db
        .from("agent_attachments")
        .select(
          "id,conversation_id,display_name,object_ref,object_iv,object_authentication_tag,state,byte_size,detected_mime,safe_failure_code",
        )
        .eq("id", attachmentId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async (path) => {
      const db = createAdminSupabase();
      const { data, error } = await db.storage.from("attachments").download(path);
      if (error) {
        throw Object.assign(new Error("Encrypted attachment is unavailable"), {
          code: "STORAGE_DOWNLOAD_FAILED",
        });
      }
      return new Uint8Array(await data.arrayBuffer());
    },
    (input) =>
      parseAttachment({
        ...input,
        secret: env.LIGHTRAG_WORKSPACE_SECRET,
        client: lightRagClient,
      }),
    undefined,
    undefined,
    "production-attachment-worker",
    async (path, bytes) => {
      const db = createAdminSupabase();
      const { error } = await db.storage.from("attachments").upload(path, bytes, {
        contentType: "application/octet-stream",
        upsert: true,
      });
      if (error)
        throw Object.assign(new Error("Artifact storage upload failed"), {
          code: "STORAGE_UPLOAD_FAILED",
          cause: error,
        });
    },
    async (artifact) => {
      const db = createAdminSupabase();
      const { error } = await db
        .from("agent_attachment_artifacts")
        .update({
          processing_state: "ready",
          parse_job_key: artifact.parseJobKey,
          parser_version: artifact.parserVersion,
          encrypted_artifact_ref: artifact.encryptedArtifactRef,
          artifact_iv: artifact.artifactIv,
          artifact_authentication_tag: artifact.artifactAuthenticationTag,
          location_summary: artifact.locationSummary,
          safe_failure_code: null,
        })
        .eq("attachment_id", artifact.attachmentId);
      if (error) throw error;
    },
    async (attachmentId, code) => {
      const db = createAdminSupabase();
      const { error } = await db
        .from("agent_attachment_artifacts")
        .update({ processing_state: "failed", safe_failure_code: code })
        .eq("attachment_id", attachmentId);
      if (error) throw error;
    },
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const worker = productionWorker();
  const shutdown = () => {
    worker.stop();
    void worker.drain().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  void worker.run().catch((error: unknown) => {
    console.error("attachment-worker terminated", safeMessage(error));
    process.exitCode = 1;
  });
}
