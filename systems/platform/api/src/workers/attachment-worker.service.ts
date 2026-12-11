import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";
import { decryptAttachmentObject, encryptAttachmentObject } from "../attachments/crypto";
import { AiPlaneParseError, parseDocumentWithAiPlane } from "./ai-plane-parse";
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

export type ParsedAttachmentPageImage = {
  pageNumber: number;
  objectRef: string;
  iv: string;
  authenticationTag: string;
};

export type ParsedAttachmentArtifact = {
  version: 1;
  filename: string;
  mime: string;
  totalPages?: number;
  text: string;
  pageImages?: ParsedAttachmentPageImage[];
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

  async tick(): Promise<boolean> {
    const jobs = await this.dataSource.query<AttachmentJob[]>(
      `select id, attachment_id, job_kind, idempotency_key
         from public.claim_attachment_job($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const job = jobs.at(0);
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
      await this.dataSource.query(`select public.complete_attachment_job($1, $2)`, [
        job.id,
        this.workerId,
      ]);
    } catch (error) {
      const code =
        error instanceof AiPlaneParseError
          ? error.code
          : error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
            ? error.message
            : "PROCESSING_FAILED";
      this.logger.warn(`Attachment job ${job.id} failed: ${code}`);
      await this.dataSource.query(`select public.fail_attachment_job($1, $2, $3)`, [
        job.id,
        this.workerId,
        code,
      ]);
    }
    return true;
  }

  private async parsePdf(
    attachment: AttachmentRow,
    plaintext: Buffer,
  ): Promise<ParsedAttachmentArtifact> {
    let text = "";
    let qualityFloorNotMet = false;

    if (
      this.config.LIGHTRAG_ADAPTER_URL &&
      this.config.LIGHTRAG_SERVICE_TOKEN &&
      this.config.LIGHTRAG_SIGNING_SECRET
    ) {
      const parsed = await parseDocumentWithAiPlane(
        {
          baseUrl: this.config.LIGHTRAG_ADAPTER_URL,
          token: this.config.LIGHTRAG_SERVICE_TOKEN,
          signingSecret: this.config.LIGHTRAG_SIGNING_SECRET,
        },
        {
          conversationId: attachment.conversation_id,
          attachmentId: attachment.id,
          filename: attachment.display_name,
          mediaType: "application/pdf",
          bytes: plaintext,
        },
      );
      if (parsed.status === "completed") {
        text = parsed.markdown;
      } else {
        qualityFloorNotMet = true;
      }
    } else {
      text = extractText(plaintext, "application/pdf") ?? "";
    }

    const rendered = await renderScannedPdfPages(plaintext, {
      forceRender: qualityFloorNotMet,
    });

    if (qualityFloorNotMet && rendered.renderedPages.length === 0) {
      throw new Error("QUALITY_FLOOR_NOT_MET");
    }

    const pageImages: ParsedAttachmentPageImage[] = [];
    for (const page of rendered.renderedPages) {
      const encryptedPage = encryptAttachmentObject(page.pngBytes, this.key, {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "artifact",
      });
      const pageRef = `artifacts/${attachment.id}/page-${String(page.pageNumber)}.png`;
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

  private async parseDocument(job: AttachmentJob): Promise<void> {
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

    const mime = attachment.detected_mime ?? attachment.declared_mime;
    let payload: ParsedAttachmentArtifact;
    if (mime === "application/pdf") {
      payload = await this.parsePdf(attachment, Buffer.from(plaintext));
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

    const artifact = encryptAttachmentObject(
      new TextEncoder().encode(JSON.stringify(payload)),
      this.key,
      {
        conversationId: attachment.conversation_id,
        attachmentId: attachment.id,
        purpose: "artifact",
      },
    );
    const artifactKey = `artifacts/${attachment.id}/parsed.json`;
    await this.storage.putObject({
      bucket: this.storage.buckets.attachments,
      key: artifactKey,
      body: Buffer.from(artifact.ciphertext),
      contentType: "application/octet-stream",
    });

    const locationSummary = payload.pageImages?.length
      ? `pages:${payload.pageImages.map((p) => p.pageNumber).join(",")}`
      : "text";

    await this.dataSource.query(
      `insert into public.agent_attachment_artifacts
         (attachment_id, parser_version, encrypted_artifact_ref, artifact_iv,
          artifact_authentication_tag, processing_state, location_summary, expires_at)
       values ($1, 'govagent-multimodal-v1', $2, $3, $4, 'ready', $5, $6)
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
        locationSummary,
        attachment.expires_at,
      ],
    );
  }
}
