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
import {
  AgentMcpLoader,
  restrictConnectionTools,
  type AgentMcpConnection,
  type AgentMcpTool,
} from "./agent-mcp";
import {
  AgentOperationsService,
  checksum,
  normalizeValidation,
  type AgentOperationRow,
  type DraftShape,
} from "./ppid-operations.service";
import {
  SkillRuntimeLoader,
  type SkillCatalogEntry,
  type SkillSearchResult,
} from "./skill-runtime";
import {
  ServiceRegistryService,
  serviceOfferPrompt,
  type ActiveService,
} from "./service-registry.service";
import {
  documentsFromAttachments,
  documentPolicyIssues,
  draftInputSchema,
  humanizeFieldKey,
  reviewFields,
  reviewMetadataSchema,
  type ReviewMetadata,
} from "./service-contract";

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
  serviceEnded: boolean;
};

const NO_EVIDENCE_TEXT =
  "Sumber terbit yang tersedia belum menjawab pertanyaan itu. Saya tidak menemukan bukti resmi yang cocok.";

const SERVICE_SEARCH_RULES = [
  "## Pencarian layanan",
  "- Percakapan ini belum memiliki layanan aktif.",
  "- Gunakan search_services untuk menemukan layanan yang tersedia berdasarkan nama atau kebutuhan warga.",
  "- Hasil pencarian hanya memuat identitas publik layanan. Jangan menebak instruksi, dokumen, atau tool instansi.",
  "- Jika maksud warga ambigu, tanyakan lebih dahulu sebelum menawarkan satu layanan.",
  "- Gunakan offer_service hanya dengan ID layanan yang berasal dari hasil search_services.",
].join("\n");

const LEGACY_PPID_REVIEW: ReviewMetadata = {
  schemaVersion: 1,
  serviceName: "Permohonan informasi",
  action: "Kirim permohonan",
  consequence: "Setelah dikirim, PPID mencatat permohonan resmi dan menerbitkan nomor registrasi.",
  draftShape: "flat",
  fields: [
    { path: "nama_lengkap", label: "Nama lengkap" },
    { path: "nik", label: "NIK" },
    { path: "alamat", label: "Alamat" },
    { path: "pekerjaan", label: "Pekerjaan" },
    { path: "no_telpon", label: "Nomor telepon" },
    { path: "email", label: "Email" },
    { path: "rincian_informasi", label: "Rincian informasi" },
    { path: "tujuan_penggunaan", label: "Tujuan penggunaan" },
    { path: "cara_memperoleh", label: "Cara memperoleh" },
    { path: "cara_mendapatkan_salinan", label: "Cara mendapatkan salinan" },
  ],
  documents: [{ fieldKey: "ktp", label: "Identitas pemohon", required: true }],
  expiresInSeconds: 1_800,
};

/**
 * Connections discovered before the review contract was published keep a
 * compatible gate. The fallback is derived from the tool contract already in
 * the database and never executes without the platform review flow.
 */
function legacyReviewMetadata(tool: AgentMcpTool): ReviewMetadata | null {
  if (tool.reviewMetadata) return tool.reviewMetadata;
  if (tool.name === "ppid.create_information_request") return LEGACY_PPID_REVIEW;
  if (!tool.validationTool) return null;
  const documents = Object.entries(tool.documentPolicy).map(([fieldKey, policy]) => ({
    fieldKey,
    label: humanizeFieldKey(fieldKey),
    required: policy.required,
  }));
  const nested =
    tool.inputSchema.properties &&
    typeof tool.inputSchema.properties === "object" &&
    "payload" in (tool.inputSchema.properties as Record<string, unknown>);
  return {
    schemaVersion: 1,
    serviceName: humanizeFieldKey(
      tool.name
        .split(".")
        .at(-1)
        ?.replace(/^submit_/, "") ?? tool.name,
    ),
    action: "Kirim pengajuan",
    consequence: `Setelah dikirim, ${tool.connectionName} mencatat pengajuan resmi dan menerbitkan nomor tiket.`,
    draftShape: nested ? "payload_documents" : "flat",
    fields: [],
    documents,
    expiresInSeconds: 1_800,
  };
}

type TransactionTool = {
  connection: AgentMcpConnection;
  tool: AgentMcpTool;
  review: ReviewMetadata;
  draftShape: DraftShape;
  platformToolName: string;
};

function platformToolNameFor(tool: AgentMcpTool): string {
  if (tool.name === "ppid.create_information_request") return "submit_ppid_information_request";
  if (tool.name === "ppid.create_objection") return "submit_ppid_objection";
  return `prepare_${tool.connectionName}_${tool.name}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
}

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
    private readonly operations: AgentOperationsService,
    private readonly skills: SkillRuntimeLoader,
    private readonly services: ServiceRegistryService,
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
    const attachmentIndex = input.attachments.map(
      (attachment) =>
        `- ${attachment.displayName} (${attachment.detectedMime}, ${attachment.contextState}, id=${attachment.id})`,
    );
    const text = [
      input.text,
      attachmentIndex.length > 0
        ? `[Lampiran percakapan]\n${attachmentIndex.join("\n")}\nGunakan id lampiran di atas hanya untuk argumen attachments pada tool persiapan; jangan mengarang id.`
        : "",
      ...textBlocks,
    ]
      .filter((block) => block.length > 0)
      .join("\n\n");
    const content: Array<Record<string, unknown>> = [
      {
        type: "input_text",
        text,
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
    activeService: ActiveService | null;
  }): string {
    const active = input.catalog.at(0) ?? null;
    const skillInstructions = active?.instructions.trim()
      ? `## Instruksi layanan: ${active.name} (${active.institutionName})\n${active.instructions}`
      : "";
    const transactionTools = input.tools.filter((tool) => tool.operationClass === "transaction");
    const transactionLines = transactionTools.map(
      (tool) =>
        `- ${platformToolNameFor(tool)} untuk ${legacyReviewMetadata(tool)?.serviceName ?? tool.name} di ${tool.connectionName}.`,
    );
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
      active
        ? [
            "## Layanan aktif",
            `- Layanan: ${active.name}`,
            `- Instansi: ${active.institutionName}`,
            "- Instruksi dan tool di bawah hanya berlaku untuk layanan aktif ini.",
            "- Gunakan search_services bila warga ingin mencari layanan lain; gunakan offer_service untuk menawarkan layanan tersebut.",
            "- Gunakan end_service hanya setelah warga menyatakan selesai dengan layanan ini.",
          ].join("\n")
        : SERVICE_SEARCH_RULES,
      transactionLines.length > 0
        ? [
            "## Pengajuan layanan",
            ...transactionLines,
            "Gunakan tool persiapan di atas untuk menyusun draf. Jangan memanggil tool transaksi MCP secara langsung.",
            "Platform meminta izin berbagi berkas, menampilkan review, lalu menunggu keputusan eksplisit warga sebelum mengirim.",
            "Pilih lampiran hanya dari percakapan warga melalui argumen attachments; jangan mengarang berkas.",
            "Untuk status, gunakan tool baca status instansi yang tersedia.",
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
      serviceEnded: false,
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
    agentId: string;
    institutionId: string | null;
    activeService: ActiveService | null;
    activationVersion: number;
    correlationId: string;
    signal: AbortSignal;
    control: RunControl;
    sink: TurnSink;
    gate: GateState;
    availableAttachments: LoadedAttachment[];
    turnId: string;
  }): {
    agent: Agent;
    servers: ReturnType<AgentMcpLoader["mcpServer"]>[];
    submitToolNames: Set<string>;
  } {
    const { control, sink } = input;
    const toolsForInstructions = input.connections.flatMap((connection) => connection.tools);
    const activeEntry = input.catalog.at(0) ?? null;
    const toolAllowed = (connectionId: string, toolName: string) =>
      !control.serviceEnded &&
      activeEntry !== null &&
      activeEntry.tools.some(
        (permission) =>
          permission.connectionId === connectionId && permission.toolName === toolName,
      );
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

    platformTools.push(
      sdkTool({
        name: "search_services",
        description:
          "Cari layanan publik yang tersedia berdasarkan nama atau kebutuhan warga. Hasil hanya memuat ID publik, nama, instansi, dan ringkasan. Gunakan ID hasil untuk offer_service.",
        parameters: z
          .object({
            query: z.string().trim().min(1).max(200),
            limit: z.number().int().min(1).max(25).default(8),
          })
          .strict(),
        execute: async ({ query, limit }) => {
          try {
            const results: SkillSearchResult[] = await this.skills.search({
              agentId: input.agentId,
              institutionId: input.institutionId,
              query,
              limit,
            });
            if (results.length === 0) {
              return "[Tidak ada layanan yang cocok. Tanyakan kebutuhan warga dengan lebih spesifik.]";
            }
            return JSON.stringify(results);
          } catch {
            this.emitTool(sink, "search_services", "failed");
            return "[Pencarian layanan sedang tidak tersedia. Coba lagi nanti.]";
          }
        },
      }),
    );

    platformTools.push(
      sdkTool({
        name: "offer_service",
        description:
          "Tawarkan satu layanan kepada warga menggunakan ID publik dari search_services. Jika ada layanan lain yang sedang aktif, tanyakan apakah warga ingin beralih.",
        parameters: z.object({ serviceId: z.uuid() }).strict(),
        execute: async ({ serviceId }) => {
          if (control.serviceEnded) {
            return "[Layanan sudah diakhiri. Pencarian layanan tetap tersedia.]";
          }
          const entry = await this.skills.loadEntry({
            agentId: input.agentId,
            institutionId: input.institutionId,
            skillId: serviceId,
          });
          if (!entry) {
            this.emitTool(sink, "offer_service", "failed");
            return "[Layanan tersebut tidak lagi tersedia. Cari ulang layanan yang berlaku.]";
          }
          if (input.activeService?.skillId === entry.skillId) {
            return `[Layanan ${entry.name} sudah aktif. Lanjutkan percakapan layanan ini.]`;
          }
          try {
            const offer = await this.services.createOffer({
              conversationId: input.conversationId,
              entry,
              activationVersion: input.activationVersion,
              switchingFrom: input.activeService,
            });
            const prompt: PromptDescriptor = serviceOfferPrompt(offer, input.activeService);
            control.pendingPrompt = prompt;
            control.operationId = null;
            control.publicState = "awaiting_confirmation";
            sink.emit({ version: 1, type: "state", state: control.publicState });
            sink.emit({ version: 1, type: "prompt", prompt });
            return `[Tawaran layanan ${entry.name} dari ${entry.institutionName} sudah ditampilkan. Tunggu keputusan warga; jangan menjalankan tool layanan ini sebelum disetujui.]`;
          } catch (error) {
            const code = (error as { code?: string }).code;
            this.emitTool(sink, "offer_service", "failed");
            if (code === "40001") {
              return "[Pilihan layanan berubah. Tampilkan tawaran baru setelah memastikan layanan yang dimaksud.]";
            }
            return "[Tawaran layanan tidak dapat dibuat saat ini. Coba lagi.]";
          }
        },
      }),
    );

    if (input.activeService) {
      platformTools.push(
        sdkTool({
          name: "end_service",
          description:
            "Kosongkan layanan aktif setelah warga menyatakan selesai atau ingin mengakhiri layanan ini.",
          parameters: z.object({}).strict(),
          execute: async () => {
            if (control.serviceEnded) {
              return "[Layanan sudah diakhiri.]";
            }
            control.serviceEnded = true;
            control.pendingPrompt = null;
            try {
              await this.services.end(input.conversationId);
            } catch {
              this.emitTool(sink, "end_service", "failed");
              return "[Layanan belum dapat diakhiri. Coba lagi.]";
            }
            control.publicState = "active";
            sink.emit({ version: 1, type: "state", state: "active" });
            return "[Layanan diakhiri. Akses instansi ditutup; warga dapat mencari layanan berikutnya.]";
          },
        }),
      );
    }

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
            if (control.serviceEnded) {
              this.emitTool(sink, "read_skill_resource", "failed");
              return "[Layanan sudah diakhiri; resource tidak tersedia.]";
            }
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

    const transactionTools: TransactionTool[] = input.connections.flatMap((connection) =>
      connection.tools.flatMap((tool) => {
        if (tool.operationClass !== "transaction") return [];
        const review = legacyReviewMetadata(tool);
        if (!review || !tool.validationTool) return [];
        return [
          {
            connection,
            tool,
            review,
            draftShape: review.draftShape,
            platformToolName: platformToolNameFor(tool),
          },
        ];
      }),
    );

    for (const transaction of transactionTools) {
      const { tool, review, draftShape, platformToolName } = transaction;
      const jsonSchema = draftInputSchema({
        toolName: tool.name,
        inputSchema: tool.inputSchema,
        documentPolicy: tool.documentPolicy,
        draftShape,
      });
      const parameters = z.fromJSONSchema(jsonSchema) as unknown as z.ZodType<
        Record<string, unknown>
      >;
      platformTools.push(
        sdkTool({
          name: platformToolName,
          description: `Siapkan ${review.serviceName} untuk ${tool.connectionName}. Platform memvalidasi draf, meminta izin berbagi berkas, menampilkan review, lalu menunggu keputusan warga sebelum mengirim. Pilih lampiran percakapan melalui attachments.`,
          parameters: parameters as never,
          execute: async (raw: unknown) => {
            if (!toolAllowed(tool.connectionId, tool.name)) {
              this.emitTool(sink, platformToolName, "failed");
              return "[Akses layanan sudah berubah. Minta warga memilih layanan kembali sebelum melanjutkan.]";
            }
            const parsed = parameters.safeParse(raw);
            if (!parsed.success) {
              return `[Data pengajuan belum lengkap: ${parsed.error.issues
                .map((issue) => issue.path.join("."))
                .join(", ")}]`;
            }
            const data = parsed.data;
            const rawAttachments = Array.isArray(data.attachments)
              ? (data.attachments as Array<{ attachmentId: string; fieldKey: string }>)
              : [];
            const selected = documentsFromAttachments({
              policy: tool.documentPolicy,
              attachments: rawAttachments,
            });
            const selectedKeys = new Set(selected.map((attachment) => attachment.fieldKey));
            const missingDocuments = review.documents
              .filter((document) => document.required && !selectedKeys.has(document.fieldKey))
              .map((document) => document.label);
            if (missingDocuments.length > 0) {
              this.emitTool(sink, platformToolName, "failed");
              return `[Dokumen wajib belum dipilih: ${missingDocuments.join(", ")}. Minta warga memilih berkas tersebut dari percakapan.]`;
            }
            const unavailable = selected.flatMap((attachment) => {
              const available = input.availableAttachments.find(
                (candidate) => candidate.id === attachment.attachmentId,
              );
              if (!available)
                return [`${attachment.fieldKey}: berkas tidak ditemukan pada percakapan ini.`];
              if (available.contextState !== "ready") {
                return [
                  `${available.displayName} belum siap diverifikasi; minta warga mengganti berkas tersebut.`,
                ];
              }
              return [];
            });
            if (unavailable.length > 0) {
              this.emitTool(sink, platformToolName, "failed");
              return `[Berkas belum dapat dibagikan: ${unavailable.join(" ")}]`;
            }
            const policyIssues = selected.flatMap((attachment) => {
              const available = input.availableAttachments.find(
                (candidate) => candidate.id === attachment.attachmentId,
              );
              if (!available || !Object.hasOwn(tool.documentPolicy, attachment.fieldKey)) {
                return [];
              }
              return documentPolicyIssues({
                policy: tool.documentPolicy,
                fieldKey: attachment.fieldKey,
                displayName: available.displayName,
                detectedMime: available.detectedMime,
                byteSize: available.byteSize,
              });
            });
            if (policyIssues.length > 0) {
              this.emitTool(sink, platformToolName, "failed");
              return `[Dokumen perlu diganti: ${policyIssues.join(" ")}]`;
            }
            const draftPayload =
              draftShape === "payload_documents"
                ? ((data.payload ?? {}) as Record<string, unknown>)
                : Object.fromEntries(
                    Object.entries(data).filter(
                      ([key]) => key !== "attachments" && key !== "payload",
                    ),
                  );
            const validationArgs =
              draftShape === "payload_documents"
                ? {
                    payload: draftPayload,
                    documents: selected.map((attachment) => attachment.fieldKey),
                  }
                : draftPayload;
            const validation = normalizeValidation(
              (await this.mcp.call(
                transaction.connection,
                tool.validationTool as string,
                draftShape === "payload_documents"
                  ? {
                      payload: draftPayload,
                      // File metadata is not sent before the citizen approves
                      // sharing. The post-consent check re-validates documents.
                      documents: [],
                    }
                  : validationArgs,
              )) as Record<string, unknown>,
            );
            if (
              !validation.valid &&
              (validation.missingFields.length > 0 || validation.issues.length > 0)
            ) {
              this.emitTool(sink, platformToolName, "failed");
              return `[Validasi ${review.serviceName} gagal. Field kurang: ${
                validation.missingFields.join(", ") || "-"
              }. ${validation.issues.join(" ")}]`;
            }
            const existing = await this.operations.active(input.conversationId);
            const operation = await this.operations.saveDraft({
              conversationId: input.conversationId,
              turnId: input.turnId,
              operation: tool.name,
              payload:
                draftShape === "payload_documents" ? { payload: draftPayload } : draftPayload,
              attachments: selected,
              validation: validation.raw,
              valid: true,
              state: "awaiting_consent",
              resetConsent: existing !== null,
              connectionId: transaction.connection.id,
              operationClass: "transaction",
              reviewMetadata: review,
              institutionName: transaction.connection.name,
              serviceName: review.serviceName,
              expiresAt: new Date(Date.now() + review.expiresInSeconds * 1_000),
              skillId: activeEntry?.skillId ?? null,
              skillRevisionId: activeEntry?.revisionId ?? null,
              activationVersion: input.activationVersion,
            });
            const fields = reviewFields({ metadata: review, payload: draftPayload });
            const attachmentSummaries = operation.attachments.flatMap((attachment) => {
              const available = input.availableAttachments.find(
                (candidate) => candidate.id === attachment.attachmentId,
              );
              if (!available) return [];
              const descriptor = review.documents.find(
                (document) => document.fieldKey === attachment.fieldKey,
              );
              return [
                {
                  id: available.id,
                  displayName: available.displayName,
                  detectedMime: available.detectedMime,
                  byteSize: available.byteSize,
                  fieldKey: attachment.fieldKey,
                  label: descriptor?.label ?? humanizeFieldKey(attachment.fieldKey),
                  eligible: available.contextState === "ready",
                  reasons: available.contextState === "ready" ? [] : ["Lampiran belum siap."],
                },
              ];
            });
            const common = {
              operation: tool.name,
              reviewVersion: operation.review_version,
              institution: transaction.connection.name,
              service: review.serviceName,
              action: review.action,
              consequence: review.consequence,
              operationId: operation.id,
              expiresAt: operation.expires_at?.toISOString(),
              documents: review.documents,
              fields:
                fields.length > 0
                  ? fields
                  : [{ fieldKey: "ringkasan", label: "Ringkasan", value: review.serviceName }],
              attachments: attachmentSummaries,
            };
            control.operationId = operation.id;
            control.pendingPrompt =
              operation.state === "awaiting_review"
                ? { kind: "review", ...common }
                : {
                    kind: "review_consent",
                    consentId: operation.consent_id ?? operation.confirmation_id ?? randomUUID(),
                    ...common,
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
        activeService: input.activeService,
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
    return {
      agent,
      servers,
      submitToolNames: new Set(transactionTools.map((transaction) => transaction.platformToolName)),
    };
  }

  private async runSdk(input: {
    agent: Agent;
    servers: ReturnType<AgentMcpLoader["mcpServer"]>[];
    submitToolNames: Set<string>;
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
    const submitToolNames = input.submitToolNames;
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

  private operationReview(operation: AgentOperationRow): ReviewMetadata | null {
    const parsed = reviewMetadataSchema.safeParse(operation.review_metadata);
    return parsed.success ? parsed.data : null;
  }

  private operationPayload(operation: AgentOperationRow): Record<string, unknown> {
    const payload = operation.payload;
    return payload.payload && typeof payload.payload === "object" && !Array.isArray(payload.payload)
      ? (payload.payload as Record<string, unknown>)
      : payload;
  }

  private async promptAttachments(operation: AgentOperationRow): Promise<
    Array<{
      id: string;
      displayName: string;
      detectedMime: string | null;
      byteSize: number;
      fieldKey: string;
      label: string;
      eligible: boolean;
      reasons: string[];
    }>
  > {
    const review = this.operationReview(operation);
    const attachments = operation.attachments;
    if (attachments.length === 0) return [];
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        display_name: string;
        detected_mime: string | null;
        declared_mime: string;
        byte_size: string | number;
        state: string;
      }>
    >(
      `select id, display_name, detected_mime, declared_mime, byte_size, state
         from public.agent_attachments
        where conversation_id = $1 and id = any($2::uuid[])`,
      [operation.conversation_id, attachments.map((attachment) => attachment.attachmentId)],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return attachments.flatMap((attachment) => {
      const row = byId.get(attachment.attachmentId);
      if (!row) return [];
      const descriptor = review?.documents.find(
        (document) => document.fieldKey === attachment.fieldKey,
      );
      return [
        {
          id: row.id,
          displayName: row.display_name,
          detectedMime: row.detected_mime ?? row.declared_mime,
          byteSize: Number(row.byte_size),
          fieldKey: attachment.fieldKey,
          label: descriptor?.label ?? humanizeFieldKey(attachment.fieldKey),
          eligible: row.state === "ready" || row.state === "attached_to_form",
          reasons:
            row.state === "ready" || row.state === "attached_to_form"
              ? []
              : ["Lampiran belum siap."],
        },
      ];
    });
  }

  private async reviewPrompt(operation: AgentOperationRow): Promise<PromptDescriptor> {
    const review = this.operationReview(operation);
    const payload = this.operationPayload(operation);
    const fields = review
      ? reviewFields({ metadata: review, payload })
      : Object.entries(payload).map(([key, value]) => ({
          fieldKey: key,
          label: humanizeFieldKey(key),
          value: typeof value === "string" ? value : JSON.stringify(value),
        }));
    return {
      kind: "review",
      operation: operation.operation,
      reviewVersion: operation.review_version,
      institution: operation.institution_name ?? undefined,
      service: operation.service_name ?? review?.serviceName ?? operation.operation,
      action: review?.action,
      consequence: review?.consequence,
      operationId: operation.id,
      expiresAt: operation.expires_at?.toISOString(),
      documents: review?.documents,
      fields:
        fields.length > 0
          ? fields
          : [
              {
                fieldKey: "ringkasan",
                label: "Ringkasan",
                value: operation.service_name ?? operation.operation,
              },
            ],
      attachments: await this.promptAttachments(operation),
    };
  }

  private async validateAfterConsent(input: {
    operation: AgentOperationRow;
    connections: AgentMcpConnection[];
  }): Promise<{ valid: boolean; message: string | null }> {
    const found = this.mcp.findTool(input.connections, input.operation.operation);
    if (!found) return { valid: false, message: "Layanan instansi tidak tersedia." };
    const review = this.operationReview(input.operation);
    if (!review) return { valid: true, message: null };
    const tool = found.tool;
    if (review.draftShape === "flat") {
      return { valid: true, message: null };
    }
    const attachments = await this.promptAttachments(input.operation);
    const validation = normalizeValidation(
      (await this.mcp.call(found.connection, tool.validationTool as string, {
        payload: this.operationPayload(input.operation),
        documents: attachments.map((attachment) => ({
          field_key: attachment.fieldKey,
          filename: attachment.displayName,
          mime_type: attachment.detectedMime ?? "application/octet-stream",
          size_bytes: attachment.byteSize,
        })),
      })) as Record<string, unknown>,
    );
    if (validation.valid) return { valid: true, message: null };
    const documents = validation.missingDocuments.join(", ") || "-";
    const fields = validation.missingFields.join(", ") || "-";
    return {
      valid: false,
      message: `Dokumen atau isian perlu diperiksa sebelum dikirim. Field kurang: ${fields}. Dokumen kurang: ${documents}. ${validation.issues.join(" ")}`,
    };
  }

  private async dispatchConfirmed(input: {
    operation: AgentOperationRow;
    connections: AgentMcpConnection[];
    sink: TurnSink;
  }): Promise<{ status: "submitted" | "unknown"; ticketNumber?: string; text: string }> {
    const toolName = input.operation.operation;
    if (input.operation.expires_at && input.operation.expires_at.getTime() <= Date.now()) {
      return {
        status: "unknown",
        text: "Review pengajuan sudah kedaluwarsa sehingga tidak ada data yang dikirim. Silakan siapkan pengajuan baru.",
      };
    }
    const create =
      (input.operation.connection_id
        ? input.connections
            .filter((connection) => connection.id === input.operation.connection_id)
            .flatMap((connection) =>
              connection.tools
                .filter((tool) => tool.name === toolName)
                .map((tool) => ({ connection, tool })),
            )
            .at(0)
        : undefined) ??
      this.mcp.findTool(input.connections, toolName) ??
      null;
    if (!create) {
      return {
        status: "unknown",
        text: "Layanan instansi tidak tersedia saat ini. Silakan coba lagi.",
      };
    }
    const review = this.operationReview(input.operation);
    const reconcileTool =
      create.tool.reconcileTool ??
      (toolName.startsWith("ppid.") ? "ppid.reconcile_information_request" : null);
    this.emitTool(input.sink, toolName, "started");
    const result = await this.operations.dispatch({
      operation: input.operation,
      connection: create.connection,
      toolName,
      draftShape: review?.draftShape ?? "flat",
      call: (connection, name, args) => this.mcp.call(connection, name, args),
      reconcile: async (connection, key) => {
        if (!reconcileTool) return {};
        const raw = await this.mcp.call(connection, reconcileTool, {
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
      this.emitTool(input.sink, toolName, "succeeded");
      return {
        status: "submitted",
        ticketNumber: result.ticketNumber,
        text: `Pengajuan Anda telah terdaftar dengan nomor ${result.ticketNumber}. Simpan nomor tersebut untuk mengecek status melalui Gov-Agent.`,
      };
    }
    this.emitTool(input.sink, toolName, "unknown");
    input.sink.emit({
      version: 1,
      type: "error",
      code: "MUTATION_UNKNOWN",
      retryable: true,
    });
    return {
      status: "unknown",
      text: "Respons layanan instansi terputus. Pengajuan sedang direkonsiliasi; jangan mengirim ulang sebelum statusnya dipastikan.",
    };
  }

  private decisionMatchesPrompt(prompt: PromptDescriptor, turn: TurnRequest["input"]): boolean {
    if (turn.type === "consent") {
      return (
        (prompt.kind === "consent" || prompt.kind === "review_consent") &&
        prompt.consentId === turn.consentId
      );
    }
    if (turn.type === "review") {
      return (
        prompt.kind === "review" &&
        (turn.reviewVersion === undefined || prompt.reviewVersion === turn.reviewVersion) &&
        (turn.operationId === undefined || prompt.operationId === turn.operationId)
      );
    }
    if (turn.type === "confirmation") {
      return prompt.kind === "confirmation" && prompt.confirmationId === turn.confirmationId;
    }
    return false;
  }

  private operationAccess(input: {
    operation: AgentOperationRow;
    activeService: ActiveService | null;
    activeEntry: SkillCatalogEntry | null;
    activationVersion: number;
  }): { allowed: boolean; message: string | null } {
    if (!input.operation.skill_id) {
      // Legacy conversations seeded before service activation still use the
      // existing review gate. As soon as a service is active, a draft without
      // a skill binding is not allowed to dispatch.
      if (input.activeService) {
        return {
          allowed: false,
          message:
            "Draf lama tidak terikat pada layanan aktif. Pilih layanan dan siapkan draf baru sebelum mengirim.",
        };
      }
      return { allowed: true, message: null };
    }
    if (!input.activeService) {
      return {
        allowed: false,
        message:
          "Layanan untuk draf ini sudah tidak aktif. Pilih layanan kembali sebelum melanjutkan pengajuan.",
      };
    }
    if (!input.activeEntry) {
      return {
        allowed: false,
        message:
          "Revisi layanan aktif sudah berubah atau tidak dapat dimuat. Kartu lama tidak dapat dikirim; pilih layanan kembali.",
      };
    }
    if (
      input.activeService.skillId !== input.operation.skill_id ||
      input.activeService.revisionId !== input.operation.skill_revision_id ||
      input.activationVersion !== (input.operation.activation_version ?? 0)
    ) {
      return {
        allowed: false,
        message:
          "Pilihan layanan telah berubah. Kartu lama tidak dapat digunakan; lanjutkan dari draf layanan yang sedang aktif.",
      };
    }
    const connectionId = input.operation.connection_id ?? null;
    if (
      connectionId &&
      !input.activeEntry.tools.some(
        (permission) =>
          permission.connectionId === connectionId &&
          permission.toolName === input.operation.operation,
      )
    ) {
      return {
        allowed: false,
        message:
          "Instruksi layanan telah diperbarui sehingga draf lama tidak dapat dikirim. Siapkan ulang draf layanan ini.",
      };
    }
    return { allowed: true, message: null };
  }

  private draftNote(operation: AgentOperationRow | null): string {
    if (!operation) return "";
    if (["submitted", "cancelled", "failed", "unknown"].includes(operation.state)) return "";
    if (operation.expires_at && operation.expires_at.getTime() <= Date.now()) return "";
    return `\n\n[Draf layanan {${operation.service_name ?? operation.operation}} masih tersimpan di server. Operasi: ${
      operation.operation
    }. Payload: ${JSON.stringify(operation.payload)}. Lampiran: ${JSON.stringify(
      operation.attachments,
    )}. Jika warga ingin melanjutkan, validasi ulang data lalu tampilkan review baru; jangan mengirim tanpa keputusan warga.]`;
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
      const serviceState = await this.services.loadState(input.conversationId);
      if (gate.pendingPrompt?.kind === "service_offer" && !serviceState.pendingOffer) {
        gate = initialGateState();
      } else if (!gate.pendingPrompt && serviceState.pendingOffer) {
        gate.pendingPrompt = serviceOfferPrompt(serviceState.pendingOffer, serviceState.active);
      }
      let activeService = serviceState.active;
      let activationVersion = serviceState.activationVersion;
      let activeEntry = activeService
        ? await this.skills.loadEntry({
            agentId: agent.id,
            institutionId: conversation.institution_id,
            skillId: activeService.skillId,
            expectedRevisionId: activeService.connectionId ? null : activeService.revisionId,
            expectedRevision: activeService.revision,
            expectedDigest: activeService.digest,
          })
        : null;
      if (!activeEntry) activeService = null;
      let activeOperation = activeService
        ? await this.operations.active(input.conversationId, activeService.skillId)
        : await this.operations.active(input.conversationId);
      const spaces = await this.loadAllowedSpaces(conversation.institution_id);
      const allConnections = activeEntry ? await this.mcp.load(conversation.institution_id) : [];
      const connections = activeEntry
        ? restrictConnectionTools(allConnections, activeEntry.tools)
        : [];
      const catalog = activeEntry ? [activeEntry] : [];
      if (activeOperation) control.operationId = activeOperation.id;
      const currentTurn = input.request.input;
      if (currentTurn.type === "message") {
        userMessageText = currentTurn.text;
        currentAttachmentIds = currentTurn.attachmentIds;
      }

      const decision =
        currentTurn.type === "consent" ||
        currentTurn.type === "review" ||
        currentTurn.type === "confirmation"
          ? currentTurn.accepted
          : null;

      if (currentTurn.type === "service_selection") {
        const offeredName =
          gate.pendingPrompt?.kind === "service_offer" ? gate.pendingPrompt.serviceName : null;
        const previousName = activeService?.name ?? null;
        const result = await this.services.decide({
          conversationId: input.conversationId,
          offerId: currentTurn.offerId,
          accepted: currentTurn.accepted,
        });
        gate = initialGateState();
        publicState = "active";
        control.operationId = null;
        if (result.outcome === "accepted" && result.state.active) {
          activeService = result.state.active;
          activationVersion = result.state.activationVersion;
          activeEntry = await this.skills.loadEntry({
            agentId: agent.id,
            institutionId: conversation.institution_id,
            skillId: activeService.skillId,
            expectedRevisionId: activeService.connectionId ? null : activeService.revisionId,
            expectedRevision: activeService.revision,
            expectedDigest: activeService.digest,
          });
          const draft = await this.operations.active(input.conversationId, activeService.skillId);
          assistantText = previousName
            ? `Layanan ${activeService.name} dari ${activeService.institution} aktif menggantikan ${previousName}.`
            : `Layanan ${activeService.name} dari ${activeService.institution} aktif.`;
          if (!activeEntry) {
            assistantText +=
              " Namun revisi layanan aktif tidak dapat dimuat saat ini; cari ulang layanan sebelum melanjutkan.";
          }
          if (draft && draft.state !== "submitted" && draft.state !== "cancelled") {
            assistantText += ` Draf ${activeService.name} yang masih berlaku dapat dilanjutkan.`;
          }
          userMessageText = "Setujui pemilihan layanan.";
        } else if (result.outcome === "rejected") {
          assistantText = activeService
            ? `Tawaran ${offeredName ?? "layanan"} ditutup. Layanan ${activeService.name} tetap aktif.`
            : `Tawaran ${offeredName ?? "layanan"} ditutup.`;
          userMessageText = "Tolak pemilihan layanan.";
        } else if (result.outcome === "expired") {
          assistantText = activeService
            ? `Tawaran ${offeredName ?? "layanan"} sudah kedaluwarsa. Layanan ${activeService.name} tetap aktif.`
            : `Tawaran ${offeredName ?? "layanan"} sudah kedaluwarsa. Silakan cari layanan kembali.`;
          userMessageText = "Keputusan pemilihan layanan kedaluwarsa.";
        } else if (result.outcome === "unavailable") {
          assistantText = activeService
            ? `Layanan ${offeredName ?? "yang ditawarkan"} sudah berubah atau tidak tersedia. Layanan ${activeService.name} tetap aktif.`
            : `Layanan ${offeredName ?? "yang ditawarkan"} sudah berubah atau tidak tersedia. Silakan cari layanan kembali.`;
          userMessageText = "Pemilihan layanan tidak tersedia.";
        } else {
          assistantText = activeService
            ? `Keputusan ini sudah tidak berlaku. Layanan ${activeService.name} tetap aktif.`
            : "Keputusan ini sudah tidak berlaku. Silakan cari layanan kembali.";
          userMessageText = "Keputusan pemilihan layanan lama.";
        }
        sink.emit({ version: 1, type: "state", state: publicState });
      } else if (currentTurn.type === "end_service") {
        const endedName = activeService?.name ?? null;
        activationVersion = await this.services.end(input.conversationId);
        activeService = null;
        activeEntry = null;
        activeOperation = null;
        gate = initialGateState();
        publicState = "active";
        control.operationId = null;
        assistantText = endedName
          ? `Layanan ${endedName} telah diakhiri. Riwayat percakapan tetap tersimpan dan pencarian layanan kembali tersedia.`
          : "Tidak ada layanan aktif. Pencarian layanan tetap tersedia.";
        userMessageText = "Akhiri layanan.";
        sink.emit({ version: 1, type: "state", state: publicState });
      } else if (currentTurn.type === "cancel") {
        if (activeOperation && activeOperation.id === currentTurn.operationId) {
          await this.operations.closeReview(activeOperation.id);
          userMessageText = "Tutup kartu review.";
          assistantText =
            "Kartu review ditutup. Draf tetap tersimpan selama masih berlaku dan dapat ditinjau kembali.";
        } else {
          assistantText = "Kartu review tersebut sudah tidak berlaku. Tidak ada data yang diubah.";
        }
        gate = initialGateState();
        publicState = "completed";
      } else if (gate.pendingPrompt?.kind === "handoff") {
        publicState = "handoff";
        assistantText = "";
      } else if (gate.pendingPrompt?.kind === "service_offer" && decision !== null) {
        publicState = "awaiting_confirmation";
        assistantText =
          "Tawaran layanan masih menunggu keputusan pada kartu layanan. Gunakan tombol setujui atau tolak.";
      } else if (
        gate.pendingPrompt &&
        decision !== null &&
        !this.decisionMatchesPrompt(gate.pendingPrompt, currentTurn)
      ) {
        publicState = "active";
        assistantText =
          "Kartu keputusan ini sudah tidak berlaku. Muat ulang percakapan untuk melihat keputusan terbaru.";
        sink.emit({ version: 1, type: "state", state: publicState });
      } else if (
        gate.pendingPrompt &&
        decision !== null &&
        activeOperation &&
        !this.operationAccess({
          operation: activeOperation,
          activeService,
          activeEntry,
          activationVersion,
        }).allowed
      ) {
        const access = this.operationAccess({
          operation: activeOperation,
          activeService,
          activeEntry,
          activationVersion,
        });
        await this.operations.closeReview(activeOperation.id);
        gate = initialGateState();
        publicState = "active";
        assistantText =
          access.message ??
          "Pilihan layanan telah berubah. Kartu lama tidak dapat digunakan untuk mengirim data.";
        sink.emit({ version: 1, type: "state", state: publicState });
      } else if (gate.pendingPrompt && decision !== null) {
        if (!decision) {
          if (activeOperation) await this.operations.cancel(activeOperation.id);
          gate = initialGateState();
          publicState = "completed";
          assistantText = "Pengajuan dibatalkan. Tidak ada data yang dikirim ke layanan instansi.";
        } else if (
          gate.pendingPrompt.kind === "review_consent" ||
          gate.pendingPrompt.kind === "consent"
        ) {
          if (!activeOperation) throw new AppError(409, "OPERATION_NOT_FOUND");
          await this.operations.consent(activeOperation.id, true, "awaiting_review");
          const updated = await this.operations.byId(activeOperation.id);
          if (!updated) throw new AppError(409, "OPERATION_NOT_FOUND");
          const revalidation = await this.validateAfterConsent({
            operation: updated,
            connections,
          });
          if (!revalidation.valid) {
            await this.operations.cancel(updated.id);
            gate = initialGateState();
            publicState = "completed";
            assistantText =
              revalidation.message ?? "Dokumen perlu diganti sebelum pengajuan dapat dilanjutkan.";
            sink.emit({ version: 1, type: "state", state: publicState });
          } else {
            const prompt = await this.reviewPrompt(updated);
            gate = this.promptState(prompt, updated.id, updated);
            publicState = "awaiting_review";
            sink.emit({ version: 1, type: "state", state: publicState });
            sink.emit({ version: 1, type: "prompt", prompt });
          }
        } else if (gate.pendingPrompt.kind === "review") {
          if (!activeOperation) throw new AppError(409, "OPERATION_NOT_FOUND");
          if (activeOperation.review_version !== gate.pendingPrompt.reviewVersion) {
            const prompt = await this.reviewPrompt(activeOperation);
            gate = this.promptState(prompt, activeOperation.id, activeOperation);
            publicState = "awaiting_review";
            sink.emit({ version: 1, type: "state", state: publicState });
            sink.emit({ version: 1, type: "prompt", prompt });
          } else {
            publicState = "executing_tool";
            sink.emit({ version: 1, type: "state", state: publicState });
            await this.operations.confirm(activeOperation.id);
            const confirmed = await this.operations.byId(activeOperation.id);
            if (!confirmed) throw new AppError(409, "OPERATION_NOT_FOUND");
            control.operationId = confirmed.id;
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
                  "Respons layanan instansi terputus. Pengajuan sedang direkonsiliasi dan tidak boleh dikirim ulang.",
              };
              gate = this.promptState(prompt, confirmed.id, confirmed);
              publicState = "handoff";
              control.mutationResult = { status: "unknown" };
              sink.emit({ version: 1, type: "prompt", prompt });
              sink.emit({ version: 1, type: "state", state: publicState });
            }
          }
        } else {
          if (!activeOperation) throw new AppError(409, "OPERATION_NOT_FOUND");
          const promptReviewVersion =
            "reviewVersion" in gate.pendingPrompt
              ? gate.pendingPrompt.reviewVersion
              : activeOperation.review_version;
          if (activeOperation.review_version !== promptReviewVersion) {
            const prompt = await this.reviewPrompt(activeOperation);
            gate = this.promptState(prompt, activeOperation.id, activeOperation);
            publicState = "awaiting_review";
            sink.emit({ version: 1, type: "state", state: publicState });
            sink.emit({ version: 1, type: "prompt", prompt });
          } else {
            publicState = "executing_tool";
            sink.emit({ version: 1, type: "state", state: publicState });
            await this.operations.confirm(activeOperation.id);
            const confirmed = await this.operations.byId(activeOperation.id);
            if (!confirmed) throw new AppError(409, "OPERATION_NOT_FOUND");
            control.operationId = confirmed.id;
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
                  "Respons layanan instansi terputus. Pengajuan sedang direkonsiliasi dan tidak boleh dikirim ulang.",
              };
              gate = this.promptState(prompt, confirmed.id, confirmed);
              publicState = "handoff";
              control.mutationResult = { status: "unknown" };
              sink.emit({ version: 1, type: "prompt", prompt });
              sink.emit({ version: 1, type: "state", state: publicState });
            }
          }
        }
      } else if (
        gate.pendingPrompt &&
        gate.pendingPrompt.kind !== "service_offer" &&
        currentTurn.type === "message" &&
        activeOperation
      ) {
        // Editing a draft: give the model the current server-side payload and
        // force a fresh validation/review before any submission. Closing the
        // active prompt first makes the previously displayed card stale, so a
        // plain chat message (including "ya") can never confirm it.
        await this.operations.closeReview(activeOperation.id);
        gate = initialGateState();
        publicState = "active";
        sink.emit({ version: 1, type: "state", state: publicState });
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
          agentId: agent.id,
          institutionId: conversation.institution_id,
          activeService,
          activationVersion,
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
        )}. Operasi: ${activeOperation.operation}. Lampiran: ${JSON.stringify(
          activeOperation.attachments,
        )}. Jika warga mengubah data, panggil tool persiapan ${activeOperation.operation} dengan payload lengkap yang sudah diperbarui.]`;
        assistantText = await this.runSdk({
          agent: built.agent,
          servers: built.servers,
          submitToolNames: built.submitToolNames,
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
            await this.operations.active(input.conversationId, activeService?.skillId ?? null),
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
          agentId: agent.id,
          institutionId: conversation.institution_id,
          activeService,
          activationVersion,
          correlationId: input.correlationId,
          signal: input.signal,
          control,
          sink,
          gate,
          availableAttachments: available,
          turnId,
        });
        const history = await this.loadHistory(input.conversationId);
        const serviceNote = activeEntry
          ? gate.pendingPrompt?.kind === "service_offer"
            ? `\n\n[Ada tawaran layanan ${gate.pendingPrompt.serviceName} yang menunggu keputusan tombol. Pesan chat tidak mengaktifkan layanan.]`
            : this.draftNote(activeOperation)
          : "";
        assistantText = await this.runSdk({
          agent: built.agent,
          servers: built.servers,
          submitToolNames: built.submitToolNames,
          history,
          conversationId: input.conversationId,
          currentText: `${userMessageText}${serviceNote}`,
          currentAttachments: attachments,
          signal: input.signal,
          sink,
          control,
        });
        publicState = control.publicState ?? "active";
        if (control.serviceEnded) {
          activeService = null;
          activeEntry = null;
          gate = initialGateState();
          publicState = "active";
        } else if (control.pendingPrompt) {
          gate = this.promptState(
            control.pendingPrompt,
            control.operationId,
            await this.operations.active(input.conversationId, activeService?.skillId ?? null),
          );
        } else if (
          control.knowledgeText !== null &&
          (!control.knowledgeEmpty || assistantText.trim().length === 0)
        ) {
          // A published knowledge answer is authoritative when one exists. When
          // retrieval found no evidence, keep the model's skill-grounded reply
          // instead of replacing it with the empty-retrieval notice.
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
