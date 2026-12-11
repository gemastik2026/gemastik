import { randomUUID } from "node:crypto";
import {
  Agent,
  MaxTurnsExceededError,
  run,
  tool as sdkTool,
  type AgentInputItem,
  type RunStreamEvent,
} from "@openai/agents";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { z } from "zod";
import type { AppConfig } from "../../config/configuration";
import { AppError } from "../../common/errors";
import { StorageService } from "../../storage/storage.service";
import { decryptAttachmentObject } from "../../attachments/crypto";
import {
  DIRECT_TEXT_MIMES,
  NATIVE_IMAGE_MIMES,
  PARSEABLE_DOCUMENT_MIMES,
} from "../../attachments/attachments.service";
import { KnowledgeRetrievalService } from "../../knowledge/knowledge-retrieval.service";
import type { ParsedAttachmentArtifact } from "../../workers/attachment-worker.service";
import {
  gateStateSchema,
  type Citation,
  type GateState,
  type PromptDescriptor,
  type PublicWorkflowState,
  type StreamEvent,
  type TurnRequest,
} from "../contracts";
import { ensureAgentsSdkBootstrap, govAgentModelInstance } from "./sdk-bootstrap";
import { mapSdkStreamEvent } from "./stream-mapper";
import { toGovAgentStreamToolName } from "./tool-names";
import { AgentMcpLoader, type AgentMcpConnection, type AgentMcpTool } from "./agent-mcp";
import {
  PpidOperationsService,
  PPID_FIELD_LABELS,
  PPID_INFORMATION_OPERATION,
  PPID_RECONCILE_OPERATION,
  checksum,
  type AgentOperationRow,
  type PpidDraft,
} from "./ppid-operations.service";
import { SkillRuntimeLoader, type SkillCatalogEntry } from "./skill-runtime";

type ConversationRow = {
  id: string;
  institution_id: string | null;
  agent_id: string;
  public_state: string;
  version: number;
  session_status: string;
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

type LoadedAttachment = {
  id: string;
  displayName: string;
  detectedMime: string;
  byteSize: number;
  contextKind: "native_image" | "document" | "unavailable";
  contextState: "pending" | "ready" | "failed" | "unavailable";
  textBlocks: string[];
  images: Array<{ data: string; mimeType: string }>;
  pageCount: number;
};

type TurnSink = {
  emit(event: StreamEvent): void;
  flush(): Promise<void>;
};

type RunControl = {
  knowledgeText: string | null;
  knowledgeCitations: Citation[];
  knowledgeEmpty: boolean;
  handoff: { reason: string } | null;
  operationId: string | null;
  pendingPrompt: PromptDescriptor | null;
  publicState: PublicWorkflowState | null;
  mutationResult: { status: "submitted" | "unknown"; ticketNumber?: string } | null;
};

const NO_EVIDENCE_TEXT =
  "Sumber terbit yang tersedia belum menjawab pertanyaan itu. Saya tidak menemukan bukti resmi yang cocok.";
const ppidDraftInput = z
  .object({
    nama_lengkap: z.string().min(1).max(255),
    nik: z.string().regex(/^[0-9]{16}$/),
    alamat: z.string().min(1).max(5_000),
    pekerjaan: z.string().min(1).max(255),
    no_telpon: z.string().regex(/^[0-9]{8,15}$/),
    email: z.email().max(255),
    rincian_informasi: z.string().min(1).max(20_000),
    tujuan_penggunaan: z.string().min(1).max(20_000),
    cara_memperoleh: z.enum(["melihat_membaca", "mendengarkan", "salinan"]),
    cara_mendapatkan_salinan: z.enum(["ambil_langsung", "email", "pos", "kurir"]),
    attachments: z
      .array(
        z
          .object({
            attachmentId: z.uuid(),
            fieldKey: z.enum(["ktp", "tor", "dokumen_pendukung"]),
          })
          .strict(),
      )
      .max(10)
      .default([]),
  })
  .strict();

@Injectable()
export class AgentRuntimeService {
  private readonly logger = new Logger(AgentRuntimeService.name);
  private readonly config: AppConfig;
  private readonly attachmentKey: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly retrieval: KnowledgeRetrievalService,
    private readonly mcp: AgentMcpLoader,
    private readonly ppid: PpidOperationsService,
    private readonly skills: SkillRuntimeLoader,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.attachmentKey = Buffer.from(this.config.GOV_AGENT_ATTACHMENT_KEY, "base64");
  }

  private async loadConversation(
    conversationId: string,
    bindingHash: string,
  ): Promise<ConversationRow> {
    const rows = await this.dataSource.query<ConversationRow[]>(
      `select id, institution_id, agent_id, public_state, version, session_status
         from public.agent_conversations
        where id = $1 and binding_hash = $2 limit 1`,
      [conversationId, bindingHash],
    );
    if (!rows[0]) throw new AppError(404, "CONVERSATION_NOT_FOUND");
    return rows[0];
  }

  private async loadAgent(agentId: string): Promise<AgentRow> {
    const rows = await this.dataSource.query<AgentRow[]>(
      `select id, institution_id, name, instructions, fallback_message
         from public.agents where id = $1 limit 1`,
      [agentId],
    );
    if (!rows[0]) throw new AppError(503, "AGENT_NOT_CONFIGURED");
    return rows[0];
  }

  private async loadGate(conversationId: string): Promise<{
    gate: GateState;
    runState: string | null;
  }> {
    const rows = await this.dataSource.query<
      Array<{ gate_state: unknown; run_state: string | null }>
    >(
      `select gate_state, run_state from public.agent_workflow_snapshots
        where conversation_id = $1 limit 1`,
      [conversationId],
    );
    const parsed = gateStateSchema.safeParse(rows[0]?.gate_state);
    return {
      gate: parsed.success ? parsed.data : initialGateState(),
      runState: rows[0]?.run_state ?? null,
    };
  }

  private async loadAllowedSpaces(institutionId: string | null): Promise<string[]> {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_spaces
        where owner_scope = 'platform'
           or (owner_scope = 'institution' and institution_id = $1)
        order by owner_scope desc, id`,
      [institutionId],
    );
    return rows.map((row) => row.id);
  }

  private async loadHistory(
    conversationId: string,
  ): Promise<Array<{ role: "user" | "assistant"; content: string; attachmentIds: string[] }>> {
    const rows = await this.dataSource.query<
      Array<{ role: "user" | "assistant"; content: string; attachment_ids: string[] }>
    >(
      `select role::text as role, content, attachment_ids
         from public.agent_messages
        where conversation_id = $1
        order by ordinal desc
        limit 20`,
      [conversationId],
    );
    return rows.reverse().map((row) => ({
      role: row.role,
      content: row.content,
      attachmentIds: row.attachment_ids,
    }));
  }

  private async decryptObject(input: {
    conversationId: string;
    attachmentId: string;
    purpose: "original" | "artifact";
    objectRef: string;
    iv: string;
    tag: string;
  }): Promise<Uint8Array> {
    const ciphertext = await this.storage.getObjectBytes(
      this.storage.buckets.attachments,
      input.objectRef,
    );
    return decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(ciphertext),
        iv: Buffer.from(input.iv, "hex"),
        authenticationTag: Buffer.from(input.tag, "hex"),
      },
      this.attachmentKey,
      {
        conversationId: input.conversationId,
        attachmentId: input.attachmentId,
        purpose: input.purpose,
      },
    );
  }

  async loadAttachments(
    conversationId: string,
    attachmentIds: string[],
    strict: boolean,
  ): Promise<LoadedAttachment[]> {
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
    const output: LoadedAttachment[] = [];

    for (const id of uniqueIds) {
      const row = byId.get(id);
      if (!row) {
        if (strict) throw new AppError(403, "SCOPE_VIOLATION");
        continue;
      }
      if (row.expires_at.getTime() <= Date.now()) {
        if (strict) throw new AppError(400, "INVALID_REQUEST");
        continue;
      }
      if (row.state !== "ready" && row.state !== "attached_to_form") {
        if (strict) throw new AppError(409, "ATTACHMENT_CONTEXT_NOT_READY");
        continue;
      }
      const mime = row.detected_mime ?? row.declared_mime;
      const isImage = NATIVE_IMAGE_MIMES.has(mime);
      const isText = DIRECT_TEXT_MIMES.has(mime);
      const isDocument = PARSEABLE_DOCUMENT_MIMES.has(mime);
      const item: LoadedAttachment = {
        id: row.id,
        displayName: row.display_name,
        detectedMime: mime,
        byteSize: Number(row.byte_size),
        contextKind: isImage ? "native_image" : isText || isDocument ? "document" : "unavailable",
        contextState: isImage
          ? "ready"
          : isText
            ? "ready"
            : isDocument
              ? artifactById.get(row.id)?.processing_state === "ready"
                ? "ready"
                : artifactById.get(row.id)?.processing_state === "failed"
                  ? "failed"
                  : "pending"
              : "unavailable",
        textBlocks: [],
        images: [],
        pageCount: 0,
      };

      if (isImage) {
        const bytes = await this.decryptObject({
          conversationId,
          attachmentId: row.id,
          purpose: "original",
          objectRef: row.object_ref,
          iv: row.object_iv,
          tag: row.object_authentication_tag,
        });
        item.images.push({ data: Buffer.from(bytes).toString("base64"), mimeType: mime });
        item.textBlocks.push(`[Lampiran gambar: ${row.display_name}]`);
      } else if (isText) {
        const bytes = await this.decryptObject({
          conversationId,
          attachmentId: row.id,
          purpose: "original",
          objectRef: row.object_ref,
          iv: row.object_iv,
          tag: row.object_authentication_tag,
        });
        item.textBlocks.push(
          `[Lampiran teks: ${row.display_name} (${mime})]\n${new TextDecoder().decode(bytes)}\n[/Lampiran teks]`,
        );
      } else if (isDocument) {
        const artifact = artifactById.get(row.id);
        if (!artifact || artifact.processing_state !== "ready") {
          if (strict && artifact?.processing_state !== "failed") {
            throw new AppError(409, "ATTACHMENT_CONTEXT_NOT_READY");
          }
          if (artifact?.processing_state === "failed") {
            item.textBlocks.push(`[Lampiran ${row.display_name} gagal diproses]`);
          }
        } else if (
          artifact.encrypted_artifact_ref &&
          artifact.artifact_iv &&
          artifact.artifact_authentication_tag
        ) {
          const bytes = await this.decryptObject({
            conversationId,
            attachmentId: row.id,
            purpose: "artifact",
            objectRef: artifact.encrypted_artifact_ref,
            iv: artifact.artifact_iv,
            tag: artifact.artifact_authentication_tag,
          });
          const raw = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
          if (artifact.parser_version === "govagent-multimodal-v1") {
            const parsed = JSON.parse(raw) as ParsedAttachmentArtifact;
            if (parsed.text) {
              item.textBlocks.push(
                `[Lampiran dokumen: ${row.display_name}]\n${parsed.text}\n[/Lampiran dokumen]`,
              );
            }
            if (parsed.pageImages && parsed.pageImages.length > 0) {
              item.pageCount = parsed.pageImages.length;
              for (const page of parsed.pageImages) {
                const png = await this.decryptObject({
                  conversationId,
                  attachmentId: row.id,
                  purpose: "artifact",
                  objectRef: page.objectRef,
                  iv: page.iv,
                  tag: page.authenticationTag,
                });
                item.images.push({
                  data: Buffer.from(png).toString("base64"),
                  mimeType: "image/png",
                });
                item.textBlocks.push(
                  `[Gambar halaman ${String(page.pageNumber)} dari ${row.display_name}]`,
                );
              }
            }
          } else {
            item.textBlocks.push(
              `[Lampiran dokumen: ${row.display_name}]\n${raw}\n[/Lampiran dokumen]`,
            );
          }
        }
      } else {
        item.textBlocks.push(`[Lampiran: ${row.display_name} (${mime}) tidak didukung]`);
      }
      output.push(item);
    }
    return output;
  }

  private modelInput(input: { text: string; attachments: LoadedAttachment[] }): AgentInputItem {
    const textBlocks = input.attachments.flatMap((attachment) => attachment.textBlocks);
    const images = input.attachments.flatMap((attachment) => attachment.images);
    const content: Array<Record<string, unknown>> = [
      {
        type: "input_text",
        text: textBlocks.length > 0 ? `${input.text}\n\n${textBlocks.join("\n\n")}` : input.text,
      },
      ...images.map((image) => ({
        type: "input_image",
        image: `data:${image.mimeType};base64,${image.data}`,
        detail: "auto",
      })),
    ];
    return {
      type: "message",
      role: "user",
      content,
    } as unknown as AgentInputItem;
  }

  private compileInstructions(input: {
    agent: AgentRow;
    catalog: SkillCatalogEntry[];
    tools: AgentMcpTool[];
  }): string {
    const skillInstructions = input.catalog
      .filter((skill) => skill.instructions.trim().length > 0)
      .map((skill) => `## Skill: ${skill.name}\n${skill.instructions}`)
      .join("\n\n");
    const ppidAvailable = input.tools.some((tool) => tool.name === PPID_INFORMATION_OPERATION);
    return [
      input.agent.instructions,
      `Fallback: ${input.agent.fallback_message}`,
      [
        "## Aturan sumber",
        "- Untuk pertanyaan tentang informasi resmi, panggil knowledge_search lebih dahulu.",
        "- Jawaban dan sitasi knowledge_search sudah ditampilkan kepada warga kata demi kata; jangan mengulang jawaban panjang.",
        "- Jangan mengarang sumber, nomor registrasi, atau status layanan.",
        `- Jika tidak ada bukti terbit, sampaikan: "${NO_EVIDENCE_TEXT}"`,
      ].join("\n"),
      ppidAvailable
        ? [
            "## Pengajuan PPID",
            "Gunakan submit_ppid_information_request untuk menyiapkan permohonan informasi.",
            "Isi seluruh field yang diwajibkan dan sertakan lampiran KTP melalui attachments dengan fieldKey ktp.",
            "Jangan memanggil tool mutasi MCP secara langsung. Platform akan meminta persetujuan, menampilkan review, lalu meminta konfirmasi sebelum mengirim.",
            "Untuk mengecek status, gunakan tool ppid.lookup_status yang tersedia.",
          ].join("\n")
        : "",
      skillInstructions,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  private initialControl(): RunControl {
    return {
      knowledgeText: null,
      knowledgeCitations: [],
      knowledgeEmpty: false,
      handoff: null,
      operationId: null,
      pendingPrompt: null,
      publicState: null,
      mutationResult: null,
    };
  }

  private emitTool(
    sink: TurnSink,
    tool: string,
    status: "started" | "succeeded" | "failed" | "unknown",
  ): void {
    sink.emit({
      version: 1,
      type: "tool_status",
      tool: toGovAgentStreamToolName(tool),
      status,
    });
  }

  private buildAgent(input: {
    agent: AgentRow;
    catalog: SkillCatalogEntry[];
    connections: AgentMcpConnection[];
    spaces: string[];
    conversationId: string;
    correlationId: string;
    signal: AbortSignal;
    control: RunControl;
    sink: TurnSink;
    gate: GateState;
    availableAttachments: LoadedAttachment[];
    turnId: string;
  }): { agent: Agent; servers: ReturnType<AgentMcpLoader["mcpServer"]>[] } {
    const { control, sink } = input;
    const toolsForInstructions = input.connections.flatMap((connection) => connection.tools);
    const platformTools: unknown[] = [];

    platformTools.push(
      sdkTool({
        name: "knowledge_search",
        description:
          "Cari jawaban atas pertanyaan informasi dari sumber resmi yang sudah diterbitkan. Jawaban dan sitasi ditampilkan langsung kepada warga.",
        parameters: z.object({ query: z.string().min(1).max(2_000) }).strict(),
        execute: async ({ query }) => {
          try {
            const result = await this.retrieval.answer({
              knowledgeSpaceIds: input.spaces,
              query,
              correlationId: input.correlationId,
              signal: input.signal,
              onToken: (delta) => {
                sink.emit({ version: 1, type: "token", delta });
              },
              onCitation: (citation) => {
                sink.emit({
                  version: 1,
                  type: "citation",
                  citation: citation,
                });
              },
            });
            control.knowledgeText = result.text;
            control.knowledgeCitations = result.citations;
            return `${result.text}\n\n[Jawaban dan sitasi sudah ditampilkan kepada warga. Jangan ulangi; tutup dengan satu kalimat singkat.]`;
          } catch (error) {
            const code =
              error instanceof Error && "code" in error
                ? (error as { code?: unknown }).code
                : undefined;
            if (code === "RETRIEVAL_EMPTY") {
              control.knowledgeEmpty = true;
              control.knowledgeText = NO_EVIDENCE_TEXT;
              return NO_EVIDENCE_TEXT;
            }
            this.emitTool(sink, "knowledge_search", "failed");
            if (code === "SCOPE_VIOLATION") {
              sink.emit({
                version: 1,
                type: "error",
                code: "SCOPE_VIOLATION",
                retryable: false,
              });
            } else {
              sink.emit({
                version: 1,
                type: "error",
                code: "RETRIEVAL_UNAVAILABLE",
                retryable: true,
              });
            }
            throw error;
          }
        },
      }),
    );

    platformTools.push(
      sdkTool({
        name: "request_handoff",
        description: "Alihkan percakapan ke petugas manusia bila permintaan di luar kewenangan.",
        parameters: z.object({ reason: z.string().min(1).max(500) }).strict(),
        execute: ({ reason }) => {
          control.handoff = { reason };
          return "Permintaan alih ke petugas telah dicatat.";
        },
      }),
    );

    if (input.catalog.some((skill) => skill.resources.length > 0)) {
      platformTools.push(
        sdkTool({
          name: "read_skill_resource",
          description:
            "Baca resource dari revisi Skill aktif. Isi skill dengan nama canonical, path persis dari manifest, dan baca bertahap.",
          parameters: z
            .object({
              skill: z.string().min(1).max(120),
              path: z.string().min(1).max(1_024),
              offset: z.number().int().nonnegative().default(0),
              limit: z.number().int().positive().max(32_768).default(32_768),
            })
            .strict(),
          execute: async ({ skill, path, offset, limit }) => {
            const entry = input.catalog.find((candidate) => candidate.name === skill);
            if (!entry) {
              this.emitTool(sink, "read_skill_resource", "failed");
              return "[Skill tidak ditemukan pada revisi aktif.]";
            }
            try {
              const result = await this.skills.readResource({
                entry,
                path,
                offset,
                limit,
              });
              return JSON.stringify(result);
            } catch {
              this.emitTool(sink, "read_skill_resource", "failed");
              return "[Resource Skill tidak dapat dibaca.]";
            }
          },
        }),
      );
    }

    const createTool = input.connections
      .flatMap((connection) => connection.tools)
      .find((tool) => tool.name === PPID_INFORMATION_OPERATION);
    if (createTool) {
      platformTools.push(
        sdkTool({
          name: "submit_ppid_information_request",
          description:
            "Siapkan permohonan informasi PPID. Platform memvalidasi data, menampilkan persetujuan dan review, lalu meminta konfirmasi sebelum mengirim. Lampiran KTP wajib melalui attachments.",
          parameters: ppidDraftInput,
          execute: async (raw) => {
            const parsed = ppidDraftInput.safeParse(raw);
            if (!parsed.success) {
              return `[Data pengajuan belum lengkap: ${parsed.error.issues
                .map((issue) => issue.path.join("."))
                .join(", ")}]`;
            }
            const { attachments, ...draft } = parsed.data;
            if (!attachments.some((attachment) => attachment.fieldKey === "ktp")) {
              this.emitTool(sink, "submit_ppid_information_request", "failed");
              return "[Lampiran KTP wajib disiapkan. Minta warga mengunggah KTP lalu ulangi pengajuan.]";
            }
            const validation = await this.ppid.validate({
              connections: input.connections,
              call: (connection, name, args) => this.mcp.call(connection, name, args),
              payload: draft,
            });
            if (!validation.valid) {
              this.emitTool(sink, "submit_ppid_information_request", "failed");
              return `[Validasi PPID gagal. Field kurang: ${validation.missingFields.join(", ") || "-"}. ${validation.issues.join(
                " ",
              )}]`;
            }
            const existing = await this.ppid.active(input.conversationId);
            const operation = await this.ppid.upsertDraft({
              conversationId: input.conversationId,
              turnId: input.turnId,
              payload: draft,
              attachments,
              validation: validation.raw,
              valid: true,
              state: "awaiting_consent",
              resetConsent: existing !== null,
            });
            const fields = (Object.keys(PPID_FIELD_LABELS) as Array<keyof PpidDraft>).map(
              (key) => ({
                fieldKey: key,
                label: PPID_FIELD_LABELS[key],
                value: draft[key],
              }),
            );
            const attachmentSummaries = operation.attachments.flatMap((attachment) => {
              const available = input.availableAttachments.find(
                (candidate) => candidate.id === attachment.attachmentId,
              );
              if (!available) return [];
              return [
                {
                  id: available.id,
                  displayName: available.displayName,
                  detectedMime: available.detectedMime,
                  byteSize: available.byteSize,
                  fieldKey: attachment.fieldKey,
                  eligible: available.contextState === "ready",
                  reasons: available.contextState === "ready" ? [] : ["Lampiran belum siap."],
                },
              ];
            });
            control.operationId = operation.id;
            control.pendingPrompt =
              operation.state === "awaiting_review"
                ? {
                    kind: "review",
                    operation: PPID_INFORMATION_OPERATION,
                    reviewVersion: operation.review_version,
                    fields: fields.filter((field) => field.fieldKey !== "nik"),
                    attachments: attachmentSummaries,
                  }
                : {
                    kind: "review_consent",
                    consentId: operation.consent_id ?? operation.confirmation_id ?? randomUUID(),
                    operation: PPID_INFORMATION_OPERATION,
                    reviewVersion: operation.review_version,
                    fields,
                    attachments: attachmentSummaries,
                  };
            control.publicState =
              operation.state === "awaiting_review" ? "awaiting_review" : "awaiting_consent";
            sink.emit({ version: 1, type: "state", state: control.publicState });
            sink.emit({
              version: 1,
              type: "prompt",
              prompt: control.pendingPrompt,
            });
            return operation.state === "awaiting_review"
              ? "[Data berubah. Review baru sudah ditampilkan; minta warga memeriksa kembali.]"
              : "[Ringkasan dan persetujuan sudah ditampilkan. Jangan ulangi data; tunggu keputusan warga.]";
          },
        }),
      );
    }

    const servers = input.connections
      .filter((connection) => connection.readOnlyTools.length > 0)
      .map((connection) => this.mcp.mcpServer(connection));

    const agent = new Agent({
      name: "gov-conversation-agent",
      instructions: this.compileInstructions({
        agent: input.agent,
        catalog: input.catalog,
        tools: toolsForInstructions,
      }),
      model: govAgentModelInstance(),
      modelSettings: {
        temperature: 0,
        parallelToolCalls: false,
        toolChoice: "auto",
      },
      tools: platformTools as never,
      mcpServers: servers,
      mcpConfig: {
        errorFunction: ((context: never) => {
          const toolName =
            (context as { tool?: { name?: string } } | null)?.tool?.name ?? "institution-mcp";
          this.emitTool(sink, toolName, "failed");
          return "Layanan instansi sedang bermasalah. Sampaikan kegagalan yang dapat dicoba ulang kepada warga.";
        }) as never,
      },
    });
    return { agent, servers };
  }

  private async runSdk(input: {
    agent: Agent;
    servers: ReturnType<AgentMcpLoader["mcpServer"]>[];
    history: Array<{ role: "user" | "assistant"; content: string; attachmentIds: string[] }>;
    conversationId: string;
    currentText: string;
    currentAttachments: LoadedAttachment[];
    signal: AbortSignal;
    sink: TurnSink;
    control: RunControl;
  }): Promise<string> {
    const history: AgentInputItem[] = [];
    for (const message of input.history) {
      history.push({
        type: "message",
        role: message.role,
        content: message.content,
      } as unknown as AgentInputItem);
    }
    const current = this.modelInput({
      text: input.currentText,
      attachments: input.currentAttachments,
    });
    const submitToolNames = new Set(["submit_ppid_information_request"]);
    try {
      await Promise.all(input.servers.map((server) => server.connect()));
      const stream = await run(input.agent, [...history, current] as never, {
        stream: true,
        maxTurns: this.config.GOV_AGENT_MAX_TOOL_STEPS,
        signal: input.signal,
      });
      for await (const event of stream as AsyncIterable<RunStreamEvent>) {
        for (const mapped of mapSdkStreamEvent(event, { submitToolNames })) {
          input.sink.emit(mapped);
        }
      }
      await stream.completed;
      if (stream.interruptions.length > 0) {
        for (const interruption of stream.interruptions) {
          stream.state.reject(interruption, {
            message: "Tool ini memerlukan jalur persetujuan platform.",
          });
        }
      }
      return typeof stream.finalOutput === "string" ? stream.finalOutput : "";
    } finally {
      await Promise.allSettled(input.servers.map((server) => server.close()));
    }
  }

  private yesNo(text: string): boolean | null {
    const normalized = text.trim().toLowerCase();
    if (/^(ya|y|yes|setuju|ok|oke|lanjut|benar|silakan|kirim)\b/.test(normalized)) return true;
    if (/^(tidak|nggak|gak|no|batal|jangan|ubah)\b/.test(normalized)) return false;
    return null;
  }

  private promptState(
    prompt: PromptDescriptor,
    operationId: string | null,
    operation: AgentOperationRow | null,
  ): GateState {
    const gate = initialGateState();
    gate.pendingPrompt = prompt;
    gate.operationId = operationId;
    gate.operation =
      prompt.kind === "review_consent" || prompt.kind === "review" || prompt.kind === "confirmation"
        ? prompt.operation
        : null;
    if (operation) {
      gate.reviewVersion = operation.review_version;
      gate.pendingArguments = operation.payload;
      gate.validationFingerprint = operation.validation_fingerprint;
      if (prompt.kind === "review_consent" || prompt.kind === "consent") {
        gate.consentId = operation.consent_id;
      }
      if (prompt.kind === "review" || prompt.kind === "review_consent") {
        gate.checklist.consentRecorded = Boolean(operation.consent_accepted_at);
      }
      if (prompt.kind === "confirmation") {
        gate.checklist.consentRecorded = true;
        gate.checklist.reviewAcknowledged = true;
        gate.confirmationId = operation.confirmation_id;
      }
    }
    return gate;
  }

  private reviewPrompt(operation: AgentOperationRow): PromptDescriptor {
    return {
      kind: "review",
      operation: PPID_INFORMATION_OPERATION,
      reviewVersion: operation.review_version,
      fields: (Object.keys(PPID_FIELD_LABELS) as Array<keyof PpidDraft>).map((key) => ({
        fieldKey: key,
        label: PPID_FIELD_LABELS[key],
        value: operation.payload[key],
      })),
    };
  }

  private confirmationPrompt(operation: AgentOperationRow): PromptDescriptor {
    return {
      kind: "confirmation",
      confirmationId: operation.confirmation_id ?? randomUUID(),
      operation: PPID_INFORMATION_OPERATION,
      reviewVersion: operation.review_version,
      summary:
        "Data permohonan sudah selesai diperiksa. Setelah dikirim, permohonan akan memperoleh nomor registrasi PPID.",
    };
  }

  private async dispatchConfirmed(input: {
    operation: AgentOperationRow;
    connections: AgentMcpConnection[];
    sink: TurnSink;
  }): Promise<{ status: "submitted" | "unknown"; ticketNumber?: string; text: string }> {
    const create = this.mcp.findTool(input.connections, PPID_INFORMATION_OPERATION);
    if (!create) {
      return {
        status: "unknown",
        text: "Layanan PPID tidak tersedia saat ini. Silakan coba lagi.",
      };
    }
    this.emitTool(input.sink, "ppid.create_information_request", "started");
    const result = await this.ppid.dispatch({
      operation: input.operation,
      connection: create.connection,
      call: (connection, name, args) => this.mcp.call(connection, name, args),
      reconcile: async (connection, key) => {
        const reconcile = this.mcp.findTool(input.connections, PPID_RECONCILE_OPERATION);
        if (!reconcile) return {};
        const raw = await this.mcp.call(connection, PPID_RECONCILE_OPERATION, {
          idempotency_key: key,
        });
        const record =
          raw && typeof raw === "object" && "structuredContent" in raw
            ? ((raw as { structuredContent?: unknown }).structuredContent as Record<
                string,
                unknown
              >)
            : (raw as Record<string, unknown>);
        return record;
      },
    });
    if (result.status === "submitted" && result.ticketNumber) {
      this.emitTool(input.sink, "ppid.create_information_request", "succeeded");
      return {
        status: "submitted",
        ticketNumber: result.ticketNumber,
        text: `Permohonan Anda telah terdaftar dengan nomor registrasi ${result.ticketNumber}. Simpan nomor tersebut untuk mengecek status melalui Gov-Agent.`,
      };
    }
    this.emitTool(input.sink, "ppid.create_information_request", "unknown");
    input.sink.emit({
      version: 1,
      type: "error",
      code: "MUTATION_UNKNOWN",
      retryable: true,
    });
    return {
      status: "unknown",
      text: "Respons layanan PPID terputus. Permohonan sedang direkonsiliasi; jangan mengirim ulang sebelum statusnya dipastikan.",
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
    const sink: TurnSink = {
      emit: (event) => {
        input.write(`${JSON.stringify(event)}\n`);
      },
      flush: input.flush,
    };
    const conversation = await this.loadConversation(input.conversationId, input.bindingHash);
    const requestHash = sha256(JSON.stringify(input.request));
    const begun = await this.dataSource.query<
      Array<{ kind: string; turn_id: string | null; actual_version: number }>
    >(`select * from public.begin_agent_turn($1, $2, $3, $4)`, [
      input.conversationId,
      input.request.expectedVersion,
      input.request.idempotencyKey,
      requestHash,
    ]);
    const begin = begun[0];
    if (begin.kind === "conflict") {
      sink.emit({ version: 1, type: "error", code: "VERSION_CONFLICT", retryable: true });
      await sink.flush();
      return;
    }
    if (begin.kind === "idempotency_conflict") {
      sink.emit({ version: 1, type: "error", code: "INVALID_REQUEST", retryable: false });
      await sink.flush();
      return;
    }
    const turnId = begin.turn_id;
    if (!turnId) throw new AppError(500, "TURN_NOT_STARTED");
    sink.emit({
      version: 1,
      type: "session",
      conversationId: input.conversationId,
      snapshotVersion: conversation.version,
    });
    sink.emit({ version: 1, type: "state", state: "active" });
    await sink.flush();

    const agent = await this.loadAgent(conversation.agent_id);
    const { gate: savedGate } = await this.loadGate(input.conversationId);
    let gate: GateState = savedGate;
    let publicState: PublicWorkflowState = "active";
    let assistantText = "";
    let citations: Citation[] = [];
    let failed = false;
    let failureCode: string | null = null;
    let userMessageText: string | null = null;
    let currentAttachmentIds: string[] = [];
    const control = this.initialControl();

    try {
      ensureAgentsSdkBootstrap(this.config);
      const connections = await this.mcp.load(conversation.institution_id);
      const catalog = await this.skills.loadCatalog({
        agentId: agent.id,
        institutionId: conversation.institution_id,
      });
      const spaces = await this.loadAllowedSpaces(conversation.institution_id);
      const activeOperation = await this.ppid.active(input.conversationId);
      const currentTurn = input.request.input;
      if (currentTurn.type === "message") {
        userMessageText = currentTurn.text;
        currentAttachmentIds = currentTurn.attachmentIds;
      }

      const decision =
        currentTurn.type === "message" && gate.pendingPrompt
          ? this.yesNo(currentTurn.text)
          : currentTurn.type === "consent" ||
              currentTurn.type === "review" ||
              currentTurn.type === "confirmation"
            ? currentTurn.accepted
            : null;

      if (gate.pendingPrompt?.kind === "handoff") {
        publicState = "handoff";
        assistantText = "";
      } else if (gate.pendingPrompt && decision !== null) {
        if (!decision) {
          if (activeOperation) await this.ppid.cancel(activeOperation.id);
          gate = initialGateState();
          publicState = "completed";
          assistantText = "Pengajuan dibatalkan. Tidak ada data yang dikirim ke layanan instansi.";
        } else if (
          gate.pendingPrompt.kind === "review_consent" ||
          gate.pendingPrompt.kind === "consent"
        ) {
          if (!activeOperation) throw new AppError(409, "OPERATION_NOT_FOUND");
          await this.ppid.consent(activeOperation.id, true, "awaiting_review");
          const updated = await this.ppid.byId(activeOperation.id);
          if (!updated) throw new AppError(409, "OPERATION_NOT_FOUND");
          const prompt = this.reviewPrompt(updated);
          gate = this.promptState(prompt, updated.id, updated);
          publicState = "awaiting_review";
          sink.emit({ version: 1, type: "state", state: publicState });
          sink.emit({ version: 1, type: "prompt", prompt });
        } else if (gate.pendingPrompt.kind === "review") {
          if (!activeOperation) throw new AppError(409, "OPERATION_NOT_FOUND");
          const confirmationOperation = {
            ...activeOperation,
            confirmation_id: activeOperation.confirmation_id ?? randomUUID(),
          };
          await this.dataSource.query(
            `update public.agent_operations
                set confirmation_id = coalesce(confirmation_id, $2::uuid),
                    state = 'awaiting_confirmation', updated_at = now()
              where id = $1`,
            [activeOperation.id, confirmationOperation.confirmation_id],
          );
          const prompt = this.confirmationPrompt(confirmationOperation);
          gate = this.promptState(prompt, activeOperation.id, confirmationOperation);
          publicState = "awaiting_confirmation";
          sink.emit({ version: 1, type: "state", state: publicState });
          sink.emit({ version: 1, type: "prompt", prompt });
        } else {
          if (!activeOperation) throw new AppError(409, "OPERATION_NOT_FOUND");
          if (activeOperation.review_version !== gate.pendingPrompt.reviewVersion) {
            const prompt = this.reviewPrompt(activeOperation);
            gate = this.promptState(prompt, activeOperation.id, activeOperation);
            publicState = "awaiting_review";
            sink.emit({ version: 1, type: "state", state: publicState });
            sink.emit({ version: 1, type: "prompt", prompt });
          } else {
            publicState = "executing_tool";
            sink.emit({ version: 1, type: "state", state: publicState });
            await this.ppid.confirm(activeOperation.id);
            const confirmed = await this.ppid.byId(activeOperation.id);
            if (!confirmed) throw new AppError(409, "OPERATION_NOT_FOUND");
            const result = await this.dispatchConfirmed({
              operation: confirmed,
              connections,
              sink,
            });
            if (result.status === "submitted") {
              assistantText = result.text;
              citations = [];
              gate = initialGateState();
              publicState = "completed";
              control.mutationResult = {
                status: "submitted",
                ...(result.ticketNumber ? { ticketNumber: result.ticketNumber } : {}),
              };
              sink.emit({ version: 1, type: "state", state: publicState });
            } else {
              assistantText = result.text;
              const prompt: PromptDescriptor = {
                kind: "handoff",
                reason:
                  "Respons layanan PPID terputus. Permohonan sedang direkonsiliasi dan tidak boleh dikirim ulang.",
              };
              gate = this.promptState(prompt, confirmed.id, confirmed);
              publicState = "handoff";
              control.mutationResult = { status: "unknown" };
              sink.emit({ version: 1, type: "prompt", prompt });
              sink.emit({ version: 1, type: "state", state: publicState });
            }
          }
        }
      } else if (gate.pendingPrompt && currentTurn.type === "message" && activeOperation) {
        // Editing a draft: give the model the current server-side payload and
        // force a fresh validation/review before any submission.
        userMessageText = currentTurn.text;
        currentAttachmentIds = currentTurn.attachmentIds;
        const attachments = await this.loadAttachments(
          input.conversationId,
          currentTurn.attachmentIds,
          true,
        );
        const available = await this.loadAttachments(
          input.conversationId,
          (
            await this.dataSource.query<Array<{ id: string }>>(
              `select id from public.agent_attachments
                where conversation_id = $1 and state in ('ready', 'attached_to_form')
                order by created_at desc limit 20`,
              [input.conversationId],
            )
          ).map((row) => row.id),
          false,
        );
        const built = this.buildAgent({
          agent,
          catalog,
          connections,
          spaces,
          conversationId: input.conversationId,
          correlationId: input.correlationId,
          signal: input.signal,
          control,
          sink,
          gate,
          availableAttachments: available,
          turnId,
        });
        const history = await this.loadHistory(input.conversationId);
        const draftInstruction = `\n\n[Draft pengajuan saat ini (server): ${JSON.stringify(
          activeOperation.payload,
        )}. Lampiran: ${JSON.stringify(activeOperation.attachments)}. Jika warga mengubah data, panggil submit_ppid_information_request dengan payload lengkap yang sudah diperbarui.]`;
        assistantText = await this.runSdk({
          agent: built.agent,
          servers: built.servers,
          history,
          conversationId: input.conversationId,
          currentText: `${currentTurn.text}${draftInstruction}`,
          currentAttachments: attachments,
          signal: input.signal,
          sink,
          control,
        });
        publicState = control.publicState ?? "active";
        if (control.pendingPrompt) {
          gate = this.promptState(
            control.pendingPrompt,
            control.operationId,
            await this.ppid.active(input.conversationId),
          );
        }
      } else {
        if (currentTurn.type === "message") {
          userMessageText = currentTurn.text;
          currentAttachmentIds = currentTurn.attachmentIds;
        } else {
          userMessageText =
            currentTurn.type === "consent"
              ? `Consent ${currentTurn.accepted ? "accepted" : "declined"}.`
              : currentTurn.type === "review"
                ? `Review ${currentTurn.accepted ? "accepted" : "declined"}.`
                : `Confirmation ${currentTurn.accepted ? "accepted" : "declined"}.`;
        }
        const attachments =
          currentTurn.type === "message"
            ? await this.loadAttachments(input.conversationId, currentTurn.attachmentIds, true)
            : [];
        const available = await this.loadAttachments(
          input.conversationId,
          (
            await this.dataSource.query<Array<{ id: string }>>(
              `select id from public.agent_attachments
                where conversation_id = $1 and state in ('ready', 'attached_to_form')
                order by created_at desc limit 20`,
              [input.conversationId],
            )
          ).map((row) => row.id),
          false,
        );
        const built = this.buildAgent({
          agent,
          catalog,
          connections,
          spaces,
          conversationId: input.conversationId,
          correlationId: input.correlationId,
          signal: input.signal,
          control,
          sink,
          gate,
          availableAttachments: available,
          turnId,
        });
        const history = await this.loadHistory(input.conversationId);
        assistantText = await this.runSdk({
          agent: built.agent,
          servers: built.servers,
          history,
          conversationId: input.conversationId,
          currentText: userMessageText,
          currentAttachments: attachments,
          signal: input.signal,
          sink,
          control,
        });
        publicState = control.publicState ?? "active";
        if (control.pendingPrompt) {
          gate = this.promptState(
            control.pendingPrompt,
            control.operationId,
            await this.ppid.active(input.conversationId),
          );
        } else if (control.knowledgeText !== null) {
          assistantText = control.knowledgeText;
          citations = control.knowledgeCitations;
        } else if (control.handoff) {
          publicState = "handoff";
          gate = initialGateState();
          sink.emit({
            version: 1,
            type: "prompt",
            prompt: { kind: "handoff", reason: control.handoff.reason },
          });
          sink.emit({ version: 1, type: "state", state: publicState });
        }
      }

      if (control.mutationResult?.status === "unknown") publicState = "handoff";
    } catch (error) {
      if (error instanceof MaxTurnsExceededError) {
        failed = true;
        failureCode = "TOOL_LIMIT_REACHED";
        publicState = "failed";
        sink.emit({
          version: 1,
          type: "error",
          code: "TOOL_LIMIT_REACHED",
          retryable: true,
        });
      } else if (error instanceof Error && (error.name === "AbortError" || input.signal.aborted)) {
        await this.dataSource
          .query(`select public.finish_agent_turn_v2($1, 'failed', $2, $3, null, $4)`, [
            turnId,
            "active",
            conversation.version,
            "STREAM_CANCELLED",
          ])
          .catch(() => undefined);
        return;
      } else {
        const code =
          error instanceof AppError
            ? error.code
            : error instanceof Error && error.message === "RETRIEVAL_UNAVAILABLE"
              ? "RETRIEVAL_UNAVAILABLE"
              : "INTERNAL_ERROR";
        failed = true;
        failureCode = code;
        publicState = "failed";
        if (
          code !== "MUTATION_UNKNOWN" &&
          code !== "SCOPE_VIOLATION" &&
          code !== "RETRIEVAL_UNAVAILABLE"
        ) {
          sink.emit({
            version: 1,
            type: "error",
            code: "INTERNAL_ERROR",
            retryable: false,
          });
        }
        if (code === "RETRIEVAL_UNAVAILABLE") {
          assistantText = "Layanan pencarian sumber resmi sedang bermasalah. Silakan coba lagi.";
        } else if (code === "SCOPE_VIOLATION") {
          assistantText = "Permintaan ini berada di luar cakupan layanan yang diizinkan.";
        } else {
          assistantText = agent.fallback_message;
        }
        this.logger.warn(
          `Turn ${turnId} failed (${code}): ${
            error instanceof Error ? (error.stack ?? error.message) : String(error)
          }`,
        );
      }
    }

    if (control.pendingPrompt) {
      // The workflow prompt is rendered separately; do not persist a model
      // bubble that could contradict the server-generated review.
      assistantText = "";
    }
    const messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      citations: Citation[];
      attachment_ids: string[];
    }> = [];
    if (userMessageText !== null && userMessageText.trim().length > 0) {
      messages.push({
        id: randomUUID(),
        role: "user",
        content: userMessageText,
        citations: [],
        attachment_ids: currentAttachmentIds,
      });
    }
    if (assistantText.trim().length > 0) {
      messages.push({
        id: randomUUID(),
        role: "assistant",
        content: assistantText,
        citations,
        attachment_ids: [],
      });
    }
    const assistantId = messages.find((message) => message.role === "assistant")?.id ?? null;
    const eventType =
      control.mutationResult?.status === "submitted"
        ? "confirmation"
        : control.pendingPrompt
          ? control.pendingPrompt.kind === "confirmation"
            ? "confirmation"
            : "consent"
          : "routing";
    const eventOutcome = failed ? "failure" : "success";

    try {
      const committed = await this.dataSource.query<
        Array<{ new_version: number; message_ids: string[] }>
      >(
        `select * from public.commit_agent_workflow_boundary_v2(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, null, $6::jsonb,
           $7, $8, $9::jsonb, $10::uuid, $11, $12, $13::uuid, $14
         )`,
        [
          input.conversationId,
          turnId,
          input.request.expectedVersion,
          publicState,
          JSON.stringify(gate),
          JSON.stringify(messages),
          eventType,
          eventOutcome,
          JSON.stringify({
            source: "platform-api",
            correlationId: input.correlationId,
            operationId: control.operationId,
          }),
          input.correlationId,
          failed ? "unknown" : "completed",
          publicState,
          assistantId,
          failureCode,
        ],
      );
      const version = committed[0]?.new_version ?? conversation.version + 1;
      sink.emit({
        version: 1,
        type: "done",
        messageId: assistantId,
        finalState: publicState,
        snapshotVersion: version,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      sink.emit({
        version: 1,
        type: "error",
        code: message.includes("VERSION_CONFLICT") ? "VERSION_CONFLICT" : "INTERNAL_ERROR",
        retryable: true,
      });
      await this.dataSource
        .query(`select public.finish_agent_turn_v2($1, 'failed', $2, $3, null, $4)`, [
          turnId,
          "failed",
          conversation.version,
          "INTERNAL_ERROR",
        ])
        .catch(() => undefined);
    }
    await sink.flush();
  }
}

function initialGateState(): GateState {
  return {
    schemaVersion: 1,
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
    operationId: null,
    pendingArguments: null,
    validationFingerprint: null,
  };
}

function sha256(value: string): string {
  return checksum(value);
}
