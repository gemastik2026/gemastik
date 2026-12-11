import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { AppError } from "../common/errors";
import { AuthService } from "../auth/auth.service";
import { GLOBAL_AGENT_ID } from "../agents/global-agent";
import { StorageService } from "../storage/storage.service";
import { decryptAttachmentObject } from "../attachments/crypto";
import {
  DIRECT_TEXT_MIMES,
  NATIVE_IMAGE_MIMES,
  PARSEABLE_DOCUMENT_MIMES,
} from "../attachments/attachments.service";
import type { ParsedAttachmentArtifact } from "../workers/attachment-worker.service";
import {
  encodeStreamEvent,
  type ConversationView,
  type PublicWorkflowState,
  type StreamEvent,
  type TurnRequest,
} from "./contracts";
import { OllamaService, type ChatMessage } from "./ollama.service";

type ConversationRow = {
  id: string;
  institution_id: string | null;
  agent_id: string;
  public_state: string;
  version: number;
  session_status: string;
  expires_at: Date;
};

type AgentRow = {
  id: string;
  institution_id: string | null;
  name: string;
  instructions: string;
  fallback_message: string;
};

type AttachmentRow = {
  id: string;
  display_name: string;
  detected_mime: string | null;
  declared_mime: string;
  byte_size: string | number;
  state: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  expires_at: Date;
};

type AttachmentArtifactRow = {
  attachment_id: string;
  parser_version: string | null;
  encrypted_artifact_ref: string | null;
  artifact_iv: string | null;
  artifact_authentication_tag: string | null;
  processing_state: string;
};

type LoadedAttachmentPayload = {
  attachmentId: string;
  displayName: string;
  textBlocks: string[];
  images: string[];
  pageCount: number;
};

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

function defaultGateState() {
  return {
    schemaVersion: 1 as const,
    checklist: {
      fieldsComplete: false,
      consentRecorded: false,
      reviewAcknowledged: false,
      confirmationAccepted: false,
    },
    pendingPrompt: null,
    consentId: null,
    confirmationId: null,
    reviewVersion: 0,
    operation: null,
    pendingArguments: null,
    validationFingerprint: null,
  };
}

@Injectable()
export class ConversationsService {
  private readonly attachmentKey: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly auth: AuthService,
    private readonly ollama: OllamaService,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    const config = configService.getOrThrow<AppConfig>("app");
    this.attachmentKey = Buffer.from(config.GOV_AGENT_ATTACHMENT_KEY, "base64");
  }

  private async resolveAgent(): Promise<AgentRow> {
    const rows = await this.dataSource.query<AgentRow[]>(
      `select id, institution_id, name, instructions, fallback_message
         from public.agents
        where id = $1
        limit 1`,
      [GLOBAL_AGENT_ID],
    );
    const agent =
      rows.at(0) ??
      (
        await this.dataSource.query<AgentRow[]>(
          `select id, institution_id, name, instructions, fallback_message
             from public.agents
            order by created_at
            limit 1`,
        )
      ).at(0);
    if (!agent) throw new AppError(503, "AGENT_NOT_CONFIGURED");
    return agent;
  }

  async createConversation(bindingHash: string): Promise<ConversationView> {
    const agent = await this.resolveAgent();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const rows = await this.dataSource.query<Array<{ id: string; version: number }>>(
      `insert into public.agent_conversations
         (binding_hash, institution_id, agent_id, public_state, expires_at)
       values ($1, $2, $3, 'active', $4)
       returning id, version`,
      [bindingHash, agent.institution_id, agent.id, expiresAt],
    );
    const row = rows[0];
    return {
      conversationId: row.id,
      version: row.version,
      state: "active",
      messages: [],
      prompt: null,
    };
  }

  async resumeConversation(bindingHash: string): Promise<ConversationView> {
    const agent = await this.resolveAgent();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const rows = await this.dataSource.query<Array<{ id: string; version: number }>>(
      `select * from public.resume_or_create_agent_conversation($1, $2, $3, $4, $5)`,
      [bindingHash, agent.institution_id, agent.id, null, expiresAt],
    );
    const row = rows.at(0);
    if (!row) throw new AppError(500, "RESUME_FAILED");
    const view = await this.loadView(row.id, bindingHash);
    if (!view) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    await this.dataSource.query(`select public.touch_agent_session($1, $2)`, [row.id, bindingHash]);
    return view;
  }

  async newConversation(bindingHash: string): Promise<ConversationView> {
    const existing = await this.loadOwnedByBinding(bindingHash);
    if (existing) {
      await this.dataSource.query(`select public.request_agent_conversation_cleanup($1, $2)`, [
        existing.id,
        bindingHash,
      ]);
    }
    return this.resumeConversation(bindingHash);
  }

  async getConversation(conversationId: string, bindingHash: string): Promise<ConversationView> {
    const view = await this.loadView(conversationId, bindingHash);
    if (!view) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    return view;
  }

  async deleteConversation(conversationId: string, bindingHash: string): Promise<void> {
    const rows = await this.dataSource.query<Array<{ deleted: boolean }>>(
      `select public.delete_agent_conversation($1, $2) as deleted`,
      [conversationId, bindingHash],
    );
    if (!rows[0]?.deleted) throw new AppError(404, "CONVERSATION_NOT_FOUND");
  }

  private async loadOwnedByBinding(bindingHash: string): Promise<ConversationRow | null> {
    const rows = await this.dataSource.query<ConversationRow[]>(
      `select id, institution_id, agent_id, public_state, version,
              session_status, expires_at
         from public.agent_conversations
        where binding_hash = $1 and session_status = 'active'
        limit 1`,
      [bindingHash],
    );
    return rows[0] ?? null;
  }

  private async loadOwned(
    conversationId: string,
    bindingHash: string,
  ): Promise<ConversationRow | null> {
    const rows = await this.dataSource.query<ConversationRow[]>(
      `select id, institution_id, agent_id, public_state, version,
              session_status, expires_at
         from public.agent_conversations
        where id = $1 and binding_hash = $2
        limit 1`,
      [conversationId, bindingHash],
    );
    return rows[0] ?? null;
  }

  async loadView(conversationId: string, bindingHash: string): Promise<ConversationView | null> {
    const conversation = await this.loadOwned(conversationId, bindingHash);
    if (!conversation) return null;

    const messages = await this.dataSource.query<
      Array<{
        id: string;
        role: "user" | "assistant";
        content: string;
        status: "committed" | "failed";
        citations: unknown;
        attachment_ids: string[];
      }>
    >(
      `select id, role::text as role, content, status::text as status,
              citations, attachment_ids
         from public.agent_messages
        where conversation_id = $1
        order by ordinal`,
      [conversationId],
    );

    const referencedIds = [...new Set(messages.flatMap((message) => message.attachment_ids))];
    const summaries = new Map<
      string,
      ConversationView["messages"][number]["attachments"][number]
    >();
    if (referencedIds.length > 0) {
      const attachments = await this.dataSource.query<AttachmentRow[]>(
        `select id, display_name, detected_mime, declared_mime, byte_size, state, expires_at
           from public.agent_attachments
          where conversation_id = $1 and id = any($2::uuid[])`,
        [conversationId, referencedIds],
      );
      for (const attachment of attachments) {
        if (attachment.expires_at.getTime() <= Date.now()) continue;
        const mime = attachment.detected_mime ?? attachment.declared_mime;
        const ready = attachment.state === "ready" || attachment.state === "attached_to_form";
        const isNativeImage = NATIVE_IMAGE_MIMES.has(mime);
        const isDirectText = DIRECT_TEXT_MIMES.has(mime);
        const isParseableDoc = PARSEABLE_DOCUMENT_MIMES.has(mime);
        summaries.set(attachment.id, {
          id: attachment.id,
          displayName: attachment.display_name,
          detectedMime: mime,
          byteSize: Number(attachment.byte_size),
          contextKind: isNativeImage
            ? "native_image"
            : isDirectText || isParseableDoc
              ? "document"
              : "unavailable",
          contextState: ready
            ? isNativeImage || isDirectText
              ? "ready"
              : isParseableDoc
                ? "ready"
                : "unavailable"
            : attachment.state === "failed"
              ? "failed"
              : "pending",
        });
      }
    }

    const snapshot = await this.dataSource.query<
      Array<{ gate_state: { pendingPrompt?: unknown } }>
    >(
      `select gate_state from public.agent_workflow_snapshots
        where conversation_id = $1 limit 1`,
      [conversationId],
    );
    const pendingPrompt = snapshot[0]?.gate_state?.pendingPrompt;

    return {
      conversationId: conversation.id,
      version: conversation.version,
      state: conversation.public_state as PublicWorkflowState,
      messages: messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        status: message.status,
        citations: Array.isArray(message.citations)
          ? (message.citations as Array<Record<string, unknown>>)
          : [],
        attachments: message.attachment_ids
          .map((id) => summaries.get(id))
          .filter(
            (item): item is ConversationView["messages"][number]["attachments"][number] =>
              item !== undefined,
          ),
      })),
      prompt:
        pendingPrompt && typeof pendingPrompt === "object"
          ? (pendingPrompt as Record<string, unknown>)
          : null,
    };
  }

  async runTurn(input: {
    conversationId: string;
    bindingHash: string;
    request: TurnRequest;
    correlationId: string;
    signal: AbortSignal;
    write: (chunk: string) => void;
    flush: () => Promise<void>;
  }): Promise<void> {
    const { conversationId, bindingHash, request, correlationId, signal } = input;
    const conversation = await this.loadOwned(conversationId, bindingHash);
    if (!conversation) throw new AppError(404, "CONVERSATION_NOT_FOUND");

    const requestHash = AuthService.hashToken(JSON.stringify(request));
    const begun = await this.dataSource.query<
      Array<{ kind: string; turn_id: string | null; actual_version: number }>
    >(`select * from public.begin_agent_turn($1, $2, $3, $4)`, [
      conversationId,
      request.expectedVersion,
      request.idempotencyKey,
      requestHash,
    ]);
    const begin = begun[0];
    if (begin.kind === "conflict") {
      this.emit(input, {
        version: 1,
        type: "error",
        code: "VERSION_CONFLICT",
        retryable: true,
      });
      await input.flush();
      return;
    }
    if (begin.kind === "idempotency_conflict") {
      this.emit(input, {
        version: 1,
        type: "error",
        code: "INVALID_REQUEST",
        retryable: false,
      });
      await input.flush();
      return;
    }

    const turnId = begin.turn_id;
    if (!turnId) throw new AppError(500, "TURN_NOT_STARTED");
    this.emit(input, {
      version: 1,
      type: "session",
      conversationId,
      snapshotVersion: conversation.version,
    });
    this.emit(input, { version: 1, type: "state", state: "active" });
    await input.flush();

    const agent = await this.resolveAgent();
    const history = await this.dataSource.query<
      Array<{ role: "user" | "assistant"; content: string; attachment_ids: string[] }>
    >(
      `select role::text as role, content, attachment_ids from public.agent_messages
        where conversation_id = $1 order by ordinal desc limit 20`,
      [conversationId],
    );
    const userText =
      request.input.type === "message"
        ? request.input.text
        : request.input.type === "consent"
          ? `Consent ${request.input.accepted ? "accepted" : "declined"}.`
          : request.input.type === "review"
            ? `Review ${request.input.accepted ? "accepted" : "declined"}.`
            : `Confirmation ${request.input.accepted ? "accepted" : "declined"}.`;
    const attachmentIds = request.input.type === "message" ? request.input.attachmentIds : [];

    let currentAttachments: LoadedAttachmentPayload[] = [];
    try {
      currentAttachments = await this.loadMessageAttachments(conversationId, attachmentIds, {
        strict: true,
      });
    } catch (error) {
      const code =
        error instanceof AppError &&
        (error.code === "SCOPE_VIOLATION" ||
          error.code === "ATTACHMENT_CONTEXT_NOT_READY" ||
          error.code === "INVALID_REQUEST")
          ? error.code
          : "INTERNAL_ERROR";
      this.emit(input, {
        version: 1,
        type: "error",
        code,
        retryable: code === "ATTACHMENT_CONTEXT_NOT_READY",
      });
      await this.dataSource
        .query(`select public.finish_agent_turn_v2($1, 'failed', $2, $3, null, $4)`, [
          turnId,
          "failed",
          conversation.version,
          code,
        ])
        .catch(() => undefined);
      await input.flush();
      return;
    }

    const orderedHistory = history.reverse();
    const historyMessages: ChatMessage[] = [];
    for (const item of orderedHistory) {
      if (item.role === "user" && item.attachment_ids.length > 0) {
        const loaded = await this.loadMessageAttachments(conversationId, item.attachment_ids, {
          strict: false,
        });
        historyMessages.push(this.buildUserChatMessage(item.content, loaded));
      } else {
        historyMessages.push({ role: item.role, content: item.content });
      }
    }

    const currentUserMessage = this.buildUserChatMessage(userText, currentAttachments);
    const messages: ChatMessage[] = [
      {
        role: "system",
        content: `${agent.instructions}\n\nFallback: ${agent.fallback_message}`,
      },
      ...historyMessages,
      currentUserMessage,
    ];

    let answer = "";
    let failed = false;

    const capacity = await this.ollama.checkCapacity(messages, signal);
    if (!capacity.fits) {
      const attachmentNames = currentAttachments.map((item) =>
        item.pageCount > 0
          ? `- ${item.displayName} (${String(item.pageCount)} halaman gambar)`
          : `- ${item.displayName}`,
      );
      const guidance = [
        "Total lampiran pada percakapan ini melebihi kapasitas pemrosesan model aktif.",
        `Estimasi saat ini: ~${String(capacity.estimatedTokens)} token dan ${String(capacity.imageCount)} gambar (batas: ${String(capacity.maxInputTokens)} token, maksimum ${String(capacity.maxImages)} gambar).`,
        ...(attachmentNames.length > 0
          ? ["Lampiran pada pesan ini:", ...attachmentNames]
          : []),
        "Silakan pilih file atau rentang halaman tertentu yang ingin dianalisis terlebih dahulu agar cakupan jawaban jelas.",
      ].join("\n");
      answer = guidance;
      this.emit(input, { version: 1, type: "token", delta: guidance });
      await input.flush();
    } else {
      // Local models can take longer than a proxy's idle timeout to emit the
      // first token. Keep the NDJSON response active so reverse proxies do not
      // terminate the stream before the answer starts.
      const heartbeat = setInterval(() => {
        try {
          this.emit(input, { version: 1, type: "state", state: "active" });
          void input.flush().catch(() => undefined);
        } catch {
          // The turn loop will observe a disconnected client on its next write.
        }
      }, 10_000);
      try {
        for await (const delta of this.ollama.streamChat(messages, signal)) {
          answer += delta;
          this.emit(input, { version: 1, type: "token", delta });
          await input.flush();
        }
      } catch (error) {
        failed = true;
        const code =
          signal.aborted || (error as { name?: string }).name === "AbortError"
            ? "INTERNAL_ERROR"
            : "OLLAMA_UNAVAILABLE";
        this.emit(input, {
          version: 1,
          type: "error",
          code,
          retryable: code === "OLLAMA_UNAVAILABLE",
        });
      } finally {
        clearInterval(heartbeat);
      }
    }

    const finalState: PublicWorkflowState = failed ? "failed" : "active";
    const assistantText =
      answer.trim() ||
      (failed ? agent.fallback_message : "Maaf, saya belum dapat menjawab pertanyaan tersebut.");

    const userId = randomUUID();
    const assistantId = randomUUID();

    try {
      const committed = await this.dataSource.query<
        Array<{ new_version: number; message_ids: string[] }>
      >(
        `select * from public.commit_agent_workflow_boundary_v2(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, $6, $7::jsonb,
           $8, $9, $10::jsonb, $11::uuid, $12, $13, $14::uuid, $15
         )`,
        [
          conversationId,
          turnId,
          request.expectedVersion,
          finalState,
          JSON.stringify(defaultGateState()),
          null,
          JSON.stringify([
            {
              id: userId,
              role: "user",
              content: userText,
              citations: [],
              attachment_ids: attachmentIds,
            },
            {
              id: assistantId,
              role: "assistant",
              content: assistantText,
              citations: [],
              attachment_ids: [],
            },
          ]),
          failed ? "error" : "routing",
          failed ? "failure" : "success",
          JSON.stringify({ source: "platform-api" }),
          correlationId,
          failed ? "unknown" : "completed",
          finalState,
          assistantId,
          failed ? "OLLAMA_UNAVAILABLE" : null,
        ],
      );
      const version = committed[0]?.new_version ?? conversation.version + 1;
      this.emit(input, {
        version: 1,
        type: "done",
        messageId: assistantId,
        finalState,
        snapshotVersion: version,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const code = message.includes("VERSION_CONFLICT")
        ? "VERSION_CONFLICT"
        : message.includes("ATTACHMENT_SCOPE_VIOLATION")
          ? "SCOPE_VIOLATION"
          : "INTERNAL_ERROR";
      this.emit(input, {
        version: 1,
        type: "error",
        code,
        retryable: code !== "SCOPE_VIOLATION",
      });
      await this.dataSource
        .query(`select public.finish_agent_turn_v2($1, 'failed', $2, $3, null, $4)`, [
          turnId,
          "failed",
          conversation.version,
          code,
        ])
        .catch(() => undefined);
    }
    await input.flush();
  }

  private async decryptAttachmentData(input: {
    conversationId: string;
    attachmentId: string;
    purpose: "original" | "artifact";
    objectRef: string;
    ivHex: string;
    tagHex: string;
  }): Promise<Uint8Array> {
    const ciphertext = await this.storage.getObjectBytes(
      this.storage.buckets.attachments,
      input.objectRef,
    );
    return decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(ciphertext),
        iv: Buffer.from(input.ivHex, "hex"),
        authenticationTag: Buffer.from(input.tagHex, "hex"),
      },
      this.attachmentKey,
      {
        conversationId: input.conversationId,
        attachmentId: input.attachmentId,
        purpose: input.purpose,
      },
    );
  }

  private async loadMessageAttachments(
    conversationId: string,
    attachmentIds: string[],
    options: { strict: boolean },
  ): Promise<LoadedAttachmentPayload[]> {
    const uniqueIds = [...new Set(attachmentIds)];
    if (uniqueIds.length === 0) return [];

    const rows = await this.dataSource.query<AttachmentRow[]>(
      `select id, display_name, detected_mime, declared_mime, byte_size, state,
              object_ref, object_iv, object_authentication_tag, expires_at
         from public.agent_attachments
        where conversation_id = $1 and id = any($2::uuid[])`,
      [conversationId, uniqueIds],
    );

    const byId = new Map(rows.map((row) => [row.id, row]));
    const artifacts = await this.dataSource.query<AttachmentArtifactRow[]>(
      `select attachment_id, parser_version, encrypted_artifact_ref, artifact_iv,
              artifact_authentication_tag, processing_state
         from public.agent_attachment_artifacts
        where attachment_id = any($1::uuid[])`,
      [uniqueIds],
    );
    const artifactById = new Map(artifacts.map((row) => [row.attachment_id, row]));

    const payloads: LoadedAttachmentPayload[] = [];
    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row) {
        if (options.strict) throw new AppError(403, "SCOPE_VIOLATION");
        continue;
      }
      if (row.expires_at.getTime() <= Date.now()) {
        if (options.strict) throw new AppError(400, "INVALID_REQUEST");
        continue;
      }
      if (row.state !== "ready" && row.state !== "attached_to_form") {
        if (options.strict) throw new AppError(409, "ATTACHMENT_CONTEXT_NOT_READY");
        continue;
      }

      const mime = row.detected_mime ?? row.declared_mime;
      const item: LoadedAttachmentPayload = {
        attachmentId: row.id,
        displayName: row.display_name,
        textBlocks: [],
        images: [],
        pageCount: 0,
      };

      if (NATIVE_IMAGE_MIMES.has(mime)) {
        const bytes = await this.decryptAttachmentData({
          conversationId,
          attachmentId: row.id,
          purpose: "original",
          objectRef: row.object_ref,
          ivHex: row.object_iv,
          tagHex: row.object_authentication_tag,
        });
        item.images.push(Buffer.from(bytes).toString("base64"));
        item.textBlocks.push(`[Lampiran gambar: ${row.display_name}]`);
      } else if (DIRECT_TEXT_MIMES.has(mime)) {
        const bytes = await this.decryptAttachmentData({
          conversationId,
          attachmentId: row.id,
          purpose: "original",
          objectRef: row.object_ref,
          ivHex: row.object_iv,
          tagHex: row.object_authentication_tag,
        });
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        item.textBlocks.push(
          `[Lampiran teks: ${row.display_name} (${mime})]\n${decoded}\n[/Lampiran teks]`,
        );
      } else if (PARSEABLE_DOCUMENT_MIMES.has(mime)) {
        const artifact = artifactById.get(row.id);
        if (!artifact || artifact.processing_state === "pending") {
          if (options.strict) throw new AppError(409, "ATTACHMENT_CONTEXT_NOT_READY");
          continue;
        }
        if (artifact.processing_state === "failed") {
          item.textBlocks.push(
            `[Lampiran dokumen: ${row.display_name} gagal diproses dan isinya tidak tersedia]`,
          );
          payloads.push(item);
          continue;
        }
        if (
          artifact.encrypted_artifact_ref &&
          artifact.artifact_iv &&
          artifact.artifact_authentication_tag
        ) {
          const artifactBytes = await this.decryptAttachmentData({
            conversationId,
            attachmentId: row.id,
            purpose: "artifact",
            objectRef: artifact.encrypted_artifact_ref,
            ivHex: artifact.artifact_iv,
            tagHex: artifact.artifact_authentication_tag,
          });
          const rawText = new TextDecoder("utf-8", { fatal: false }).decode(artifactBytes);
          if (artifact.parser_version === "govagent-multimodal-v1") {
            const parsed = JSON.parse(rawText) as ParsedAttachmentArtifact;
            if (parsed.text) {
              item.textBlocks.push(
                `[Lampiran dokumen: ${row.display_name}]\n${parsed.text}\n[/Lampiran dokumen]`,
              );
            }
            if (parsed.pageImages && parsed.pageImages.length > 0) {
              item.pageCount = parsed.pageImages.length;
              for (const page of parsed.pageImages) {
                const pngBytes = await this.decryptAttachmentData({
                  conversationId,
                  attachmentId: row.id,
                  purpose: "artifact",
                  objectRef: page.objectRef,
                  ivHex: page.iv,
                  tagHex: page.authenticationTag,
                });
                item.images.push(Buffer.from(pngBytes).toString("base64"));
                item.textBlocks.push(
                  `[Gambar halaman ${String(page.pageNumber)} dari ${row.display_name}]`,
                );
              }
            }
          } else {
            item.textBlocks.push(
              `[Lampiran dokumen: ${row.display_name}]\n${rawText}\n[/Lampiran dokumen]`,
            );
          }
        }
      } else {
        item.textBlocks.push(
          `[Lampiran: ${row.display_name} (${mime}) tidak didukung untuk pembacaan langsung]`,
        );
      }

      payloads.push(item);
    }

    return payloads;
  }

  private buildUserChatMessage(
    userText: string,
    attachments: LoadedAttachmentPayload[],
  ): ChatMessage {
    if (attachments.length === 0) {
      return { role: "user", content: userText };
    }
    const textSections = attachments.flatMap((item) => item.textBlocks);
    const images = attachments.flatMap((item) => item.images);
    const combinedContent =
      textSections.length > 0 ? `${userText}\n\n${textSections.join("\n\n")}` : userText;
    return {
      role: "user",
      content: combinedContent,
      ...(images.length > 0 ? { images } : {}),
    };
  }

  private emit(input: { write: (chunk: string) => void }, event: StreamEvent): void {
    input.write(encodeStreamEvent(event));
  }
}
