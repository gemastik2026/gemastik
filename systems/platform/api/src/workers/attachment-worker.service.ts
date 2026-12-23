import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";
import { decryptAttachmentObject, encryptAttachmentObject } from "../attachments/crypto";
import {
  AiPlaneParseError,
  type AiPlaneParseConfig,
  deriveChatParseWorkspaceKey,
  parseDocumentWithAiPlane,
} from "./ai-plane-parse";
import { LeaseHeartbeat, LeaseLostError, leaseRenewed } from "./lease-heartbeat";
import { renderScannedPdfPages } from "./pdf-renderer";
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
  display_name: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  detected_mime: string | null;
  declared_mime: string;
  expires_at: Date;
};

type ParsedAttachmentPageImage = {
  pageNumber: number;
  objectRef: string;
  iv: string;
  authenticationTag: string;
};

export type ParsedAttachmentArtifact = {
  version: 1;
  filename: string;
  mime: string;
  totalPages?: number | undefined;
  text: string;
  pageImages?: ParsedAttachmentPageImage[] | undefined;
};

type PreparedAttachment = {
  artifactKey: string;
  ciphertext: Buffer;
  iv: Buffer;
  authenticationTag: Buffer;
  locationSummary: string;
  parserVersion: string;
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
      this.config.WORKER_ID ?? `attachment-${String(process.pid)}-${String(Date.now())}`;
  }

  private aiPlaneConfig(): AiPlaneParseConfig {
    const baseUrl = this.config.LIGHTRAG_ADAPTER_URL?.trim();
    const token = this.config.LIGHTRAG_SERVICE_TOKEN?.trim();
    const signingSecret = this.config.LIGHTRAG_SIGNING_SECRET?.trim();
    if (!baseUrl || !token || !signingSecret) {
      throw new AiPlaneParseError("PARSER_UNAVAILABLE", false);
    }
    return { baseUrl, token, signingSecret };
  }

  private async renewLease(jobId: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `select public.renew_attachment_job_lease($1::uuid, $2::text, $3::int) as renewed`,
      [jobId, this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    return leaseRenewed(rows);
  }

  async tick(): Promise<boolean> {
    const jobs = await this.dataSource.query<AttachmentJob[]>(
      `select id, attachment_id, job_kind, idempotency_key
         from public.claim_attachment_job($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const job = jobs.at(0);
    if (!job) return false;

    const heartbeat = new LeaseHeartbeat(
      () => this.renewLease(job.id),
      this.config.WORKER_LEASE_SECONDS,
    );
    heartbeat.start();
    try {
      if (job.job_kind === "parse_document") {
        const prepared = await this.parseDocument(job, heartbeat);
        await this.completeParsedJob(job, prepared, heartbeat);
      } else if (job.job_kind === "virus_scan") {
        await this.completeVirusScan(job, heartbeat);
      } else {
        await this.completeJobOnly(job, heartbeat);
      }
    } catch (error) {
      await heartbeat.stop();
      if (error instanceof LeaseLostError || heartbeat.lost) {
        this.logger.warn(`Attachment job ${job.id} lease lost; skipping finalization`);
        return true;
      }
      const code =
        error instanceof AiPlaneParseError
          ? error.code
          : error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
            ? error.message
            : "PROCESSING_FAILED";
      this.logger.warn(`Attachment job ${job.id} failed: ${code}`);
      await this.dataSource
        .query(`select public.fail_attachment_job($1, $2, $3)`, [job.id, this.workerId, code])
        .catch(() => undefined);
    } finally {
      await heartbeat.stop();
    }
    return true;
  }

  private async completeJobOnly(job: AttachmentJob, heartbeat: LeaseHeartbeat): Promise<void> {
    heartbeat.ensureOwned();
    await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query(`select public.complete_attachment_job($1, $2) as done`, [
        job.id,
        this.workerId,
      ]);
      if (!leaseRenewed(rows)) throw new LeaseLostError();
    });
  }

  private async completeVirusScan(job: AttachmentJob, heartbeat: LeaseHeartbeat): Promise<void> {
    heartbeat.ensureOwned();
    await this.dataSource.transaction(async (manager) => {
      const rows = await manager.query(`select public.complete_attachment_job($1, $2) as done`, [
        job.id,
        this.workerId,
      ]);
      if (!leaseRenewed(rows)) throw new LeaseLostError();
      await manager.query(
        `update public.agent_attachments
            set state = 'ready', safe_failure_code = null, updated_at = now()
          where id = $1`,
        [job.attachment_id],
      );
    });
  }

  private async completeParsedJob(
    job: AttachmentJob,
    prepared: PreparedAttachment,
    heartbeat: LeaseHeartbeat,
  ): Promise<void> {
    heartbeat.ensureOwned();
    await this.dataSource.transaction(async (manager) => {
      const attachments = await manager.query<AttachmentRow[]>(
        `select expires_at from public.agent_attachments where id = $1`,
        [job.attachment_id],
      );
      const expiresAt = attachments.at(0)?.expires_at ?? null;
      await manager.query(
        `insert into public.agent_attachment_artifacts
           (attachment_id, parser_version, encrypted_artifact_ref, artifact_iv,
            artifact_authentication_tag, processing_state, location_summary, expires_at)
         values ($1, $2, $3, $4, $5, 'processing', $6, $7)
         on conflict (attachment_id) do update
           set parser_version = excluded.parser_version,
               encrypted_artifact_ref = excluded.encrypted_artifact_ref,
               artifact_iv = excluded.artifact_iv,
               artifact_authentication_tag = excluded.artifact_authentication_tag,
               processing_state = 'processing',
               safe_failure_code = null,
               location_summary = excluded.location_summary`,
        [
          job.attachment_id,
          prepared.parserVersion,
          prepared.artifactKey,
          prepared.iv.toString("hex"),
          prepared.authenticationTag.toString("hex"),
          prepared.locationSummary,
          expiresAt,
        ],
      );
      const rows = await manager.query(`select public.complete_attachment_job($1, $2) as done`, [
        job.id,
        this.workerId,
      ]);
      if (!leaseRenewed(rows)) throw new LeaseLostError();
    });
  }

  private async parsePdf(
    attachment: AttachmentRow,
    plaintext: Buffer,
    heartbeat: LeaseHeartbeat,
    runId: string,
  ): Promise<ParsedAttachmentArtifact> {
    const aiConfig = this.aiPlaneConfig();
    const parsed = await parseDocumentWithAiPlane(aiConfig, {
      workspaceKey: deriveChatParseWorkspaceKey(attachment.conversation_id),
      profile: "chat-fast",
      filename: attachment.display_name,
      mediaType: "application/pdf",
      bytes: plaintext,
      timeoutMs: 180_000,
      signal: heartbeat.signal,
    });
    heartbeat.ensureOwned();
    let text = "";
    let qualityFloorNotMet = false;
    if (parsed.status === "completed") {
      text = parsed.markdown;
    } else {
      qualityFloorNotMet = true;
    }

    const rendered = await renderScannedPdfPages(plaintext, {
      forceRender: qualityFloorNotMet,
    });
    heartbeat.ensureOwned();

    if (qualityFloorNotMet && rendered.renderedPages.length === 0) {
      throw new Error("QUALITY_FLOOR_NOT_MET");
    }

    const pageImages: ParsedAttachmentPageImage[] = [];
    for (const page of rendered.renderedPages) {
      heartbeat.ensureOwned();
      const encryptedPage = encryptAttachmentObject(page.pngBytes, this.key, {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "artifact",
      });
      const pageRef = `artifacts/${attachment.id}/${runId}/page-${String(page.pageNumber)}.png`;
      await this.storage.putObject({
        bucket: this.storage.buckets.attachments,
        key: pageRef,
        body: Buffer.from(encryptedPage.ciphertext),
        contentType: "application/octet-stream",
      });
      pageImages.push({
        pageNumber: page.pageNumber,
        objectRef: pageRef,
        iv: Buffer.from(encryptedPage.iv).toString("hex"),
        authenticationTag: Buffer.from(encryptedPage.authenticationTag).toString("hex"),
      });
    }

    if (!text.trim() && pageImages.length === 0) {
      throw new Error("QUALITY_FLOOR_NOT_MET");
    }

    return {
      version: 1,
      filename: attachment.display_name,
      mime: "application/pdf",
      totalPages: rendered.totalPages > 0 ? rendered.totalPages : undefined,
      text: text.trim(),
      ...(pageImages.length > 0 ? { pageImages } : {}),
    };
  }

  private async parseDocument(
    job: AttachmentJob,
    heartbeat: LeaseHeartbeat,
  ): Promise<PreparedAttachment> {
    const rows = await this.dataSource.query<AttachmentRow[]>(
      `select id, conversation_id, display_name, object_ref, object_iv,
              object_authentication_tag, detected_mime, declared_mime, expires_at
         from public.agent_attachments where id = $1`,
      [job.attachment_id],
    );
    const attachment = rows.at(0);
    if (!attachment) throw new Error("ATTACHMENT_NOT_FOUND");

    const ciphertext = await this.storage.getObjectBytes(
      this.storage.buckets.attachments,
      attachment.object_ref,
    );
    const plaintext = decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(ciphertext),
        iv: Buffer.from(attachment.object_iv, "hex"),
        authenticationTag: Buffer.from(attachment.object_authentication_tag, "hex"),
      },
      this.key,
      {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "original",
      },
    );
    heartbeat.ensureOwned();

    const mime = attachment.detected_mime ?? attachment.declared_mime;
    const runId = randomUUID();
    let payload: ParsedAttachmentArtifact;
    if (mime === "application/pdf") {
      payload = await this.parsePdf(attachment, Buffer.from(plaintext), heartbeat, runId);
    } else {
      const text = extractText(plaintext, mime);
      if (text === null) {
        throw new Error("PROCESSING_FAILED");
      }
      payload = {
        version: 1,
        filename: attachment.display_name,
        mime,
        text,
      };
    }

    heartbeat.ensureOwned();
    const artifact = encryptAttachmentObject(
      new TextEncoder().encode(JSON.stringify(payload)),
      this.key,
      {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "artifact",
      },
    );
    const artifactKey = `artifacts/${attachment.id}/${runId}/parsed.json`;
    await this.storage.putObject({
      bucket: this.storage.buckets.attachments,
      key: artifactKey,
      body: Buffer.from(artifact.ciphertext),
      contentType: "application/octet-stream",
    });
    const locationSummary = payload.pageImages?.length
      ? `pages:${payload.pageImages.map((p) => p.pageNumber).join(",")}`
      : "text";
    return {
      artifactKey,
      ciphertext: Buffer.from(artifact.ciphertext),
      iv: Buffer.from(artifact.iv),
      authenticationTag: Buffer.from(artifact.authenticationTag),
      locationSummary,
      parserVersion: "govagent-multimodal-v1",
    };
  }
}
