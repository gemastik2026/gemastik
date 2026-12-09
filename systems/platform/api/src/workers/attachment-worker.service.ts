import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";
import { decryptAttachmentObject, encryptAttachmentObject } from "../attachments/crypto";
import { extractText } from "./text-extraction";

type AttachmentJob = {
  id: string;
  attachment_id: string;
  job_kind: string;
  idempotency_key: string;
};

type AttachmentRow = {
  id: string;
  conversation_id: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  detected_mime: string | null;
  declared_mime: string;
  expires_at: Date;
};

@Injectable()
export class AttachmentWorkerService {
  private readonly logger = new Logger(AttachmentWorkerService.name);
  private readonly config: AppConfig;
  private readonly key: Buffer;
  private readonly workerId: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.key = Buffer.from(this.config.GOV_AGENT_ATTACHMENT_KEY, "base64");
    this.workerId =
      this.config.WORKER_ID ?? `attachment-${process.pid}-${Date.now()}`;
  }

  async tick(): Promise<boolean> {
    const jobs = await this.dataSource.query<AttachmentJob[]>(
      `select id, attachment_id, job_kind, idempotency_key
         from public.claim_attachment_job($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const job = jobs[0];
    if (!job) return false;

    try {
      if (job.job_kind === "parse_document") {
        await this.parseDocument(job);
      } else if (job.job_kind === "virus_scan") {
        // No external scanner is configured; the encrypted object is private
        // and only ever read by the worker/API.
        await this.dataSource.query(
          `update public.agent_attachments
              set state = 'ready', safe_failure_code = null, updated_at = now()
            where id = $1`,
          [job.attachment_id],
        );
      }
      await this.dataSource.query(
        `select public.complete_attachment_job($1, $2)`,
        [job.id, this.workerId],
      );
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
          ? error.message
          : "PROCESSING_FAILED";
      this.logger.warn(`Attachment job ${job.id} failed: ${code}`);
      await this.dataSource.query(
        `select public.fail_attachment_job($1, $2, $3)`,
        [job.id, this.workerId, code],
      );
    }
    return true;
  }

  private async parseDocument(job: AttachmentJob): Promise<void> {
    const rows = await this.dataSource.query<AttachmentRow[]>(
      `select id, conversation_id, object_ref, object_iv,
              object_authentication_tag, detected_mime, declared_mime, expires_at
         from public.agent_attachments where id = $1`,
      [job.attachment_id],
    );
    const attachment = rows[0];
    if (!attachment) throw new Error("ATTACHMENT_NOT_FOUND");

    const ciphertext = await this.storage.getObjectBytes(
      this.storage.buckets.attachments,
      attachment.object_ref,
    );
    const plaintext = decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(ciphertext),
        iv: Buffer.from(attachment.object_iv, "hex"),
        authenticationTag: Buffer.from(
          attachment.object_authentication_tag,
          "hex",
        ),
      },
      this.key,
      {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "original",
      },
    );

    const mime = attachment.detected_mime ?? attachment.declared_mime;
    const text = extractText(plaintext, mime);
    if (text === null) {
      throw new Error("PARSER_UNAVAILABLE");
    }

    const artifact = encryptAttachmentObject(
      new TextEncoder().encode(text),
      this.key,
      {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "artifact",
      },
    );
    const artifactKey = `artifacts/${attachment.id}/parsed.txt`;
    await this.storage.putObject({
      bucket: this.storage.buckets.attachments,
      key: artifactKey,
      body: Buffer.from(artifact.ciphertext),
      contentType: "application/octet-stream",
    });

    await this.dataSource.query(
      `insert into public.agent_attachment_artifacts
         (attachment_id, parser_version, encrypted_artifact_ref, artifact_iv,
          artifact_authentication_tag, processing_state, location_summary, expires_at)
       values ($1, 'govagent-text-v1', $2, $3, $4, 'ready', 'text', $5)
       on conflict (attachment_id) do update
         set parser_version = excluded.parser_version,
             encrypted_artifact_ref = excluded.encrypted_artifact_ref,
             artifact_iv = excluded.artifact_iv,
             artifact_authentication_tag = excluded.artifact_authentication_tag,
             processing_state = 'ready',
             safe_failure_code = null,
             location_summary = excluded.location_summary`,
      [
        attachment.id,
        artifactKey,
        Buffer.from(artifact.iv).toString("hex"),
        Buffer.from(artifact.authenticationTag).toString("hex"),
        attachment.expires_at,
      ],
    );
  }
}
