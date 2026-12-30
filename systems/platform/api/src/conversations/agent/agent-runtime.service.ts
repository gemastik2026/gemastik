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
import {
  KnowledgeRetrievalError,
  KnowledgeRetrievalService,
  type KnowledgeTurnBudget,
} from "../../knowledge/knowledge-retrieval.service";
import { KnowledgeAccessService } from "../../knowledge/knowledge-access.service";
import type { ParsedAttachmentArtifact } from "../../workers/attachment-worker.service";
import {
  gateStateSchema,
  publicWorkflowStateSchema,
  type Citation,
  type GateState,
  type PromptDescriptor,
  type PublicWorkflowState,
  type StreamEvent,
  type TurnRequest,
} from "../contracts";
import {
  assembleKnowledgeAnswer,
  hasValidKnowledgeMarker,
  PublicTextFilter,
  type KnowledgeSection,
  type KnowledgeToolResult,
} from "./knowledge-answer";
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
  servicePlanSummary,
  type ActiveService,
  type ServiceDecision,
  type ServicePlanItem,
  type ServicePlanStatus,
} from "./service-registry.service";
import { FormDraftsService } from "./form-drafts.service";
import {
  documentsFromAttachments,
  documentPolicyIssues,
  draftInputSchema,
  humanizeFieldKey,
  reviewFields,
  reviewMetadataSchema,
  type ReviewMetadata,
} from "./service-contract";
import { isArray, isRecord, optionalRecordOf, recordOf } from "../../common/value";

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
  upload_purpose: "chat" | "form_requirement";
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

type ServiceUnavailableResult = {
  ok: false;
  code: "SERVICE_UNREACHABLE";
  serviceName: string;
  institutionName: string;
  stage: string;
  reason: string;
  retryable: boolean;
};

type TurnTrace = {
  correlationId: string;
  turnId: string;
  inputType: string;
  startedAt: number;
  tools: Array<{ name: string; status: string }>;
  rejections: Array<{ code: string }>;
  stateChanges: string[];
};

type RunControl = {
  knowledgeResults: KnowledgeToolResult[];
  knowledgeBudget: KnowledgeTurnBudget;
  knowledgeCalls: number;
  streamedChars: number;
  handoff: { reason: string } | null;
  operationId: string | null;
  pendingPrompt: PromptDescriptor | null;
  publicState: PublicWorkflowState | null;
  mutationResult: { status: "submitted" | "unknown"; ticketNumber?: string | undefined } | null;
  serviceEnded: boolean;
  serviceFailure: ServiceUnavailableResult | null;
  serviceFailurePreviousName: string | null;
};

type FormFieldState = {
  path: string;
  label: string;
  group: string;
  control: string;
  required: boolean;
  options: Array<{ value: string; label: string }>;
  hint: string | null;
  maxLength: number | null;
  aiHelp: string[];
  aiWritable: boolean;
  readOnly: boolean;
  secret: boolean;
  writeAllowed: boolean;
};

type FormState = {
  draftId: string;
  revision: number;
  operation: string;
  frozen: boolean;
  fields: FormFieldState[];
  values: Record<string, unknown>;
  documents: Record<
    string,
    { displayName: string; detectedMime: string | null; byteSize: number; eligible: boolean }
  >;
  aiHelp: boolean;
};

type UserMessageItem = Extract<AgentInputItem, { role: "user" }>;
type UserMessageContent = Exclude<UserMessageItem["content"], string>;
type UserMessagePart = UserMessageContent[number];
type SdkJsonObjectSchema = {
  type: "object";
  required: string[];
  properties: Record<string, Record<string, unknown>>;
  description?: string;
  additionalProperties: false;
};

const formFieldStateSchema = z.object({
  path: z.string(),
  label: z.string(),
  group: z.string(),
  control: z.string(),
  required: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
  hint: z.string().nullable(),
  maxLength: z.number().nullable(),
  aiHelp: z.array(z.string()),
  aiWritable: z.boolean(),
  readOnly: z.boolean(),
  secret: z.boolean(),
  writeAllowed: z.boolean(),
});
const formStateSchema: z.ZodType<FormState> = z.object({
  draftId: z.string(),
  revision: z.number(),
  operation: z.string(),
  frozen: z.boolean(),
  fields: z.array(formFieldStateSchema),
  values: z.record(z.string(), z.unknown()),
  documents: z.record(
    z.string(),
    z.object({
      displayName: z.string(),
      detectedMime: z.string().nullable(),
      byteSize: z.number(),
      eligible: z.boolean(),
    }),
  ),
  aiHelp: z.boolean(),
});
const parsedAttachmentArtifactSchema: z.ZodType<ParsedAttachmentArtifact> = z.object({
  version: z.literal(1),
  filename: z.string(),
  mime: z.string(),
  totalPages: z.number().optional(),
  text: z.string(),
  pageImages: z
    .array(
      z.object({
        pageNumber: z.number(),
        objectRef: z.string(),
        iv: z.string(),
        authenticationTag: z.string(),
      }),
    )
    .optional(),
});
const requestedAttachmentsSchema = z.array(
  z.object({ attachmentId: z.string(), fieldKey: z.string() }),
);

function sdkJsonObjectSchema(value: Record<string, unknown>): SdkJsonObjectSchema {
  const properties = value["properties"];
  const required = value["required"];
  const additionalProperties = value["additionalProperties"];
  const description = value["description"];
  if (
    value["type"] !== "object" ||
    !isRecord(properties) ||
    !isArray(required) ||
    required.some((entry) => typeof entry !== "string") ||
    additionalProperties !== false
  ) {
    throw new Error("INVALID_TOOL_SCHEMA");
  }
  const normalizedProperties: Record<string, Record<string, unknown>> = {};
  for (const [key, property] of Object.entries(properties)) {
    if (!isRecord(property)) throw new Error("INVALID_TOOL_SCHEMA");
    normalizedProperties[key] = property;
  }
  const requiredKeys = required.filter((entry): entry is string => typeof entry === "string");
  const common = {
    type: "object" as const,
    properties: normalizedProperties,
    required: requiredKeys,
    ...(typeof description === "string" ? { description } : {}),
  };
  return { ...common, additionalProperties: false };
}

function mcpErrorToolName(error: unknown): string {
  if (isRecord(error)) {
    const candidate = error["toolName"] ?? error["tool"];
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return "institution-mcp";
}

const NO_EVIDENCE_TEXT =
  "Sumber terbit yang tersedia belum menjawab pertanyaan itu. Saya tidak menemukan bukti resmi yang cocok.";

const ANSWER_WRITER_RULES = [
  "## Tahap penulisan jawaban akhir",
  "- Kamu tidak memiliki tool pada tahap ini. Jangan memanggil tool dan jangan mengaku sedang memanggil tool.",
  "- Susun satu jawaban akhir berbahasa Indonesia yang ramah dan jelas untuk warga berdasarkan pertanyaan warga, riwayat, dan hasil tool yang diberikan.",
  "- Jangan menampilkan penalaran internal, nama tool, argumen tool, kode kesalahan internal, UUID, serviceId, skillId, atau identifier internal lain.",
  "- Jangan menyalin ulang seluruh keluaran tool mentah. Ambil fakta yang relevan saja.",
  "- Untuk fakta yang berasal dari knowledge_search, gunakan penanda persis [[idKlaim]] yang sah dari hasil knowledge_search atau tulis klaim yang setia; jangan mengarang nomor sitasi.",
  "- Jangan menyatakan pengajuan atau transaksi sudah dikirim kecuali ada bukti hasil resmi yang tersedia.",
].join("\n");

type SdkAnswer = {
  text: string;
  citations: Citation[];
  streamed: boolean;
};

function rawItemOf(item: unknown): Record<string, unknown> | null {
  if (!isRecord(item)) return null;
  const raw = item["rawItem"];
  return isRecord(raw) ? raw : null;
}

function splitPublicChunks(value: string, maxLength = 512): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const character of value) {
    if (current.length + character.length > maxLength && current.length > 0) {
      chunks.push(current);
      current = "";
    }
    current += character;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function toolOutputText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

const SERVICE_SEARCH_RULES = [
  "## Katalog dan penawaran layanan",
  "- Percakapan ini belum memiliki layanan aktif.",
  "- Gunakan list_services untuk daftar katalog yang lengkap dan berhalaman. Ikuti nextCursor sampai null sebelum menyatakan daftar itu lengkap. Gunakan search_services untuk pencarian berbobot ketika warga menyebut kebutuhan atau nama.",
  "- Proyeksi publik memuat ID, nama, ringkasan, instansi, nama koneksi dan fakta operasional publik. serviceId dan skillId hanya untuk argumen tool. Saat berbicara kepada warga, sebutkan nama layanan dan instansi; jangan menyalin ID layanan dalam bentuk apa pun, termasuk [[UUID]], meskipun muncul di riwayat chat. Jangan menebak instruksi internal, dokumen sensitif, atau tool instansi di luar proyeksi itu.",
  "- Sebutkan nama, instansi, dan koneksi persis seperti hasil tool. Jika beberapa koneksi menawarkan layanan bernama sama, jelaskan pilihannya dan minta warga menentukan; jangan memilih berdasarkan urutan, revisi, atau potongan kata.",
  "- Menjawab daftar, perbedaan, syarat, biaya, atau prosedur tidak memerlukan kartu. Kartu hanya dibuat dengan memanggil offer_service ketika warga menunjukkan kebutuhan untuk memulai atau beralih layanan.",
  "- Nama layanan yang disebut warga atau skor pencarian tertinggi bukan perintah untuk menawarkan. Jika maksud masih ambigu, ajukan satu pertanyaan pembeda.",
  "- Jika warga menyatakan niat memakai layanan (mengajukan layanan, mengecek status, atau melacak tiket), WAJIB panggil offer_service pada giliran yang sama untuk kandidat teratas hasil search_services bila nama atau ringkasannya memuat seluruh kata kunci utama warga. Jangan menahan tawaran dengan pertanyaan klarifikasi di chat atau daftar kandidat lain; kandidat lain yang hanya cocok sebagian bukan alasan untuk menunda tawaran. Klarifikasi hanya diperlukan bila tidak ada kandidat yang cocok.",
  '- Istilah "permohonan" dan "keberatan" pada permintaan status merujuk pada layanan status yang deskripsinya memuat istilah tersebut, bukan layanan status izin atau kependudukan yang hanya memuat kata "pengajuan". Pilih kandidat yang memuat istilah itu dan panggil offer_service.',
  "- Pertanyaan syarat bukan niat mengajukan. Jangan meminta NIK, unggahan, atau identitas hanya untuk menjawab pertanyaan.",
  "- Jika warga menyebut beberapa kebutuhan, jelaskan setiap kandidat, bedakan tujuannya, dan ikuti urutan yang dipilih warga. Urutan adalah pilihan warga, bukan kewajiban instansi.",
  "- Jika tidak ada layanan yang sesuai, jelaskan batas cakupan katalog. Jangan mengarang layanan, syarat, biaya, atau nomor tiket.",
  "- Gunakan offer_service hanya dengan serviceId yang baru saja disajikan oleh list_services atau search_services pada percakapan ini.",
  "- Jika warga meminta mengakhiri layanan padahal percakapan ini belum memiliki layanan aktif, jelaskan bahwa tidak ada layanan aktif dan jangan memanggil tool apa pun. Permintaan berulang tidak mengubah status apa pun.",
].join("\n");

const SERVICE_FAILURE_RULES = [
  "## Kegagalan layanan",
  '- Jika offer_service atau aktivasi layanan mengembalikan hasil {"ok":false,"code":"SERVICE_UNREACHABLE",...}, sampaikan kegagalan itu kepada warga pada giliran yang sama.',
  "- Sebutkan nama layanan dan instansi yang terdampak, jelaskan bahwa aktivasi belum berhasil dan formulir belum dapat dibuka, lalu tawarkan warga mengetik “coba lagi” untuk mencoba lagi.",
  "- Jika warga sedang beralih layanan, sebutkan layanan sebelumnya yang tetap aktif dan tidak berubah.",
  "- Jangan menyebut kode teknis, nama tahap, reason, detail koneksi, atau kredensial. Jangan menjanjikan waktu pemulihan. Jangan memanggil tool layanan tujuan otomatis untuk mencoba ulang.",
].join("\n");

type TransactionTool = {
  connection: AgentMcpConnection;
  tool: AgentMcpTool;
  review: ReviewMetadata;
  draftShape: DraftShape;
  platformToolName: string;
};

function platformToolNameFor(_tool: AgentMcpTool): string {
  return "susun_draf_pengajuan";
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
    private readonly knowledgeAccess: KnowledgeAccessService,
    private readonly mcp: AgentMcpLoader,
    private readonly operations: AgentOperationsService,
    private readonly skills: SkillRuntimeLoader,
    private readonly services: ServiceRegistryService,
    private readonly forms: FormDraftsService,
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
    const spaces = await this.knowledgeAccess.authorizedSpaces(institutionId);
    return spaces.map((space) => space.id);
  }

  private async loadHistory(
    conversationId: string,
  ): Promise<Array<{ role: "user" | "assistant"; content: string; attachmentIds: string[] }>> {
    const rows = await this.dataSource.query<
      Array<{
        role: "user" | "assistant";
        content: string;
        attachment_ids: string[];
        metadata: unknown;
      }>
    >(
      `select role::text as role, content, attachment_ids, metadata
         from public.agent_messages
        where conversation_id = $1
        order by ordinal desc
        limit 20`,
      [conversationId],
    );
    return rows
      .filter((row) => !isAutomatedLegacyMessage(row.metadata))
      .reverse()
      .map((row) => ({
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
              object_ref, object_iv, object_authentication_tag, expires_at,
              upload_purpose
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
      if (row.upload_purpose === "form_requirement") {
        if (strict) throw new AppError(403, "SCOPE_VIOLATION");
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
            const parsed = parsedAttachmentArtifactSchema.parse(JSON.parse(raw));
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

  private modelInput(input: {
    text: string;
    attachments: LoadedAttachment[];
    includeImages: boolean;
  }): AgentInputItem {
    const textBlocks = input.attachments.flatMap((attachment) => attachment.textBlocks);
    const images = input.includeImages
      ? input.attachments.flatMap((attachment) => attachment.images)
      : [];
    const attachmentIndex = input.attachments.map(
      (attachment) =>
        `- ${attachment.displayName} (${attachment.detectedMime}, ${attachment.contextState}, id=${attachment.id})`,
    );
    const text = [
      input.text,
      attachmentIndex.length > 0
        ? `[Lampiran percakapan]\n${attachmentIndex.join("\n")}\nGunakan id lampiran di atas hanya untuk argumen attachments pada tool persiapan. Sertakan pasangan attachmentId dan fieldKey yang diminta. Jangan mengarang id dan jangan memakai urutan berkas sebagai pemetaan.`
        : "",
      ...textBlocks,
    ]
      .filter((block) => block.length > 0)
      .join("\n\n");
    const content: UserMessagePart[] = [
      {
        type: "input_text",
        text,
      },
      ...images.map((image) => ({
        type: "input_image" as const,
        image: `data:${image.mimeType};base64,${image.data}`,
        detail: "auto" as const,
      })),
    ];
    return {
      type: "message",
      role: "user",
      content,
    };
  }

  private compileInstructions(input: {
    agent: AgentRow;
    catalog: SkillCatalogEntry[];
    tools: AgentMcpTool[];
    activeService: ActiveService | null;
    plan: ServicePlanItem[];
    form: FormState | null;
  }): string {
    const active = input.catalog.at(0) ?? null;
    const skillInstructions = active?.instructions.trim()
      ? `## Instruksi layanan: ${active.name} (${active.institutionName})\n${active.instructions}`
      : "";
    const publicFacts =
      active && Object.keys(active.publicFacts).length > 0
        ? [
            `## Fakta operasional publik: ${active.name}`,
            "Fakta ini berasal dari katalog publik instansi. Sampaikan apa adanya; jangan menambah syarat, biaya, atau waktu yang tidak tercantum.",
            JSON.stringify(active.publicFacts),
          ].join("\n")
        : "";
    const transactionTools = input.tools.filter((tool) => tool.operationClass === "transaction");
    const transactionLines = transactionTools.map((tool) => {
      const serviceName = tool.reviewMetadata?.serviceName ?? tool.name;
      return `- ${platformToolNameFor(tool)} untuk ${serviceName} di ${tool.connectionName}. Panggil untuk memeriksa isian; jika berkas wajib belum dipilih, minta berkas lalu panggil lagi dengan attachments.`;
    });
    return [
      input.agent.instructions,
      `Fallback: ${input.agent.fallback_message}`,
      [
        "## Aturan sumber dan jawaban",
        "- WAJIB panggil knowledge_search pada giliran ini untuk setiap pertanyaan atau permintaan faktual tentang prosedur, syarat, berkas, menu, kode, biaya, aturan, atau layanan—termasuk kalimat seperti 'Saya ingin mengurus ...' dan beberapa kebutuhan sekaligus—sebelum memanggil tool lain, menjawab, atau meminta klarifikasi. Jangan mengganti bukti knowledge dengan jawaban katalog.",
        "- Gunakan pertanyaan lengkap warga sebagai kueri knowledge_search. Salin seluruh maksud dan istilah pentingnya persis, termasuk nama layanan, nama menu, kode, 'kata sandi', 'terbatas', dan beberapa kebutuhan sekaligus; jangan memecahnya menjadi beberapa panggilan atau mengganti topiknya. Satu panggilan sudah menangani multi-sumber, rantai prasyarat, dan pertanyaan lanjutan; panggil ulang hanya jika hasil pertama belum menjawab dan anggaran masih tersedia.",
        "- search_services dan list_services hanya untuk menemukan, memilih, atau menawarkan layanan, bukan untuk menjawab pertanyaan informasi. Setelah bukti knowledge dikumpulkan, keduanya boleh dipakai untuk melengkapi fakta operasional publik katalog yang tidak dicakup knowledge; jangan berhenti pada hasil katalog saja.",
        "- knowledge_search mengembalikan bukti terstruktur, bukan jawaban akhir. Pilih dan susun klaim yang relevan. Untuk mengutip klaim, tulis penanda persis [[idKlaim]] (misalnya [[K1.1.1]]) di posisi yang diinginkan; server akan menggantinya dengan klaim tervalidasi dan sitasi bernomor. Jangan menulis nomor sitasi sendiri. Jika tidak menulis penanda, server menyusun klaim tervalidasi sesuai urutan hasil.",
        "- Bedakan hasil katalog dari klaim knowledge_search. Untuk informasi katalog, jawab tanpa membuat sitasi. Gunakan penanda [[idKlaim]] hanya jika ID tersebut diberikan oleh knowledge_search untuk klaim yang dikutip. Jangan mengarang nomor sumber atau memakai ID layanan sebagai penanda sitasi.",
        "- serviceId dan skillId hanya digunakan sebagai argumen tool. Saat berbicara kepada warga, sebutkan nama layanan dan instansi. Jangan menyalin ID layanan dalam bentuk apa pun, termasuk [[UUID]], meskipun ID itu muncul di riwayat chat atau hasil tool.",
        '- Contoh jawaban katalog tanpa sitasi resmi: "Saya menemukan layanan **Permohonan Informasi** dari instansi PPID. Layanan ini digunakan untuk mengajukan permohonan informasi publik resmi, seperti permintaan salinan laporan anggaran atau dokumen pemerintah."',
        "- Sebelum mengirim jawaban, periksa kembali jawabanmu: jangan menyalin UUID/serviceId/skillId, jangan menulis penanda [[...]] selain idKlaim yang diberikan knowledge_search, dan jangan mengarang nomor sumber.",
        "- Bedakan status answered, partial, no_evidence, unavailable, forbidden dan budget_exhausted; hasil kosong bukan izin untuk mengarang atau otomatis menawarkan layanan.",
        "- Setiap fakta layanan harus dapat ditelusuri ke katalog, knowledge, atau hasil tool instansi. Jangan mengisi kekosongan dengan pengetahuan umum.",
        "- Jika dua sumber bertentangan atau sebagian pertanyaan belum terjawab, sebutkan bagian yang belum dapat dipastikan dan minta klarifikasi atau tawarkan bantuan petugas. Hindari menyimpulkan kewajiban hukum dari kolom wajib formulir.",
        `- Jika tidak ada bukti terbit untuk fakta yang diminta, sampaikan: "${NO_EVIDENCE_TEXT}"`,
        "- Jangan mengarang sumber, nomor registrasi, status layanan, biaya, atau kewajiban antarlangkah.",
      ].join("\n"),
      SERVICE_FAILURE_RULES,
      active
        ? [
            "## Layanan aktif",
            `- Layanan: ${active.name}`,
            `- Instansi: ${active.institutionName}`,
            "- Instruksi dan tool di bawah hanya berlaku untuk layanan aktif ini.",
            "- Jika warga membutuhkan layanan lain, tampilkan kandidat melalui list_services atau search_services lalu gunakan offer_service. Perpindahan hanya terjadi setelah warga menyetujui kartu; jangan menjalankan tool layanan tujuan sebelum aktivasi.",
            "- Bila warga menyatakan niat memakai layanan lain (mengajukan, mengecek status, atau melacak tiket) dan search_services mengembalikan kandidat teratas yang cocok dengan maksud warga, WAJIB panggil offer_service untuk kandidat teratas pada giliran yang sama. Jangan hanya menanyakan di chat apakah warga ingin beralih; kartu tawaran sendiri yang meminta persetujuan warga.",
            "- Panggil end_service hanya setelah warga secara jelas meminta mengakhiri, menutup, atau menghentikan layanan aktif ini untuk dirinya (misalnya “Tolong akhiri layanan ini” atau “Akhiri layanan saya”).",
            "- Jika maksud warga ambigu, tanyakan lebih dahulu apakah warga ingin mengakhiri layanan aktif tanpa memanggil end_service.",
            "- Pertanyaan seperti “Bagaimana cara mengakhiri layanan?” atau larangan seperti “Jangan akhiri dulu” bukan permintaan penutupan; jangan panggil end_service dan pertahankan layanan aktif.",
            "- Jika warga meminta mengakhiri layanan saat tidak ada layanan aktif, jelaskan bahwa tidak ada layanan aktif dan jangan memanggil end_service. Permintaan berulang tidak boleh mengubah status lagi.",
            "- Setelah end_service berhasil, sampaikan bahwa layanan sudah diakhiri dan warga dapat mencari layanan lain di chat ini. Jika tool melaporkan layanan masih aktif, jangan menyatakan layanan berakhir; sampaikan kegagalan dan tawarkan percobaan ulang.",
            "- Penutupan layanan tidak membuktikan transaksi selesai dan tidak mengirim atau membatalkan pengajuan yang sudah dikirim.",
          ].join("\n")
        : SERVICE_SEARCH_RULES,
      transactionLines.length > 0
        ? [
            "## Pengajuan layanan",
            ...transactionLines,
            "Gunakan tool persiapan di atas untuk memeriksa isian dan menyusun draf. Jangan memanggil tool transaksi MCP secara langsung.",
            "Jika tool melaporkan isian valid tetapi dokumen wajib belum dipilih, minta berkas dari percakapan lalu panggil tool yang sama dengan pasangan attachmentId dan fieldKey yang persis. Jangan mengarang atau mengganti ID berkas. Jika isian salah, perbaiki field sebelum meminta berkas.",
            input.form
              ? "Untuk koreksi satu field saat formulir aktif, gunakan edit_form_fields dengan fieldKey dan value baru; jangan mengirim atau mengulang semua data."
              : "Untuk koreksi satu field setelah draf tampil, panggil update_draft_field dengan fieldKey dan value baru; jangan mengirim atau mengulang semua data.",
            "Platform meminta izin berbagi berkas, menampilkan review, lalu menunggu keputusan eksplisit warga sebelum mengirim. Pesan chat 'ya' tidak menyetujui tindakan.",
            "Jika warga hanya bertanya konsekuensi, pertahankan kartu yang sah dan jawab tanpa mengubah data. Perubahan nyata akan menerbitkan review baru dan membatalkan versi lama.",
          ].join("\n")
        : "",
      servicePlanSummary(input.plan),
      input.form
        ? [
            "## Formulir aktif",
            `- Warga sedang mengisi formulir ${input.form.operation}. Gunakan get_form_state untuk membaca nilai yang diizinkan. Gunakan edit_form_fields hanya ketika warga meminta pengisian atau koreksi. Arahkan pengiriman ke tombol Kirim pada formulir.`,
            "- Gunakan satu draf formulir untuk seluruh pengisian dan koreksi selama formulir aktif.",
            "- Jangan menampilkan ulang NIK, email, nomor telepon, alamat, atau isi dokumen di jawaban chat. Data identitas dan dokumen persyaratan dibatasi dari konteks umum.",
            "- Gunakan edit_form_fields sebagai satu-satunya jalur perubahan formulir. Untuk permintaan mengisi/merapikan seluruh draf, isi semua kolom yang diizinkan dan didukung fakta, termasuk kolom opsional yang relevan. Untuk permintaan terbatas, ubah hanya kolom yang diminta.",
            "- Nilai tersimpan pada kolom sensitif tidak tersedia untukmu. Kamu boleh menuliskan nilai sensitif hanya bila warga memberikannya pada pesan atau berasal dari dokumen yang izin bacanya sudah diberikan.",
            "- Jika fakta yang dibutuhkan belum ada, tanyakan kepada warga. Jangan mengarang isian.",
            `- Skema kolom: ${input.form.fields
              .map((field) => {
                const options =
                  field.options.length > 0
                    ? ` opsi=${field.options.map((option) => option.value).join("|")}`
                    : "";
                const max = field.maxLength !== null ? ` maks=${String(field.maxLength)}` : "";
                const flags = [
                  field.writeAllowed ? "ai-writable" : "ai-terkunci",
                  field.secret ? "sensitif" : "",
                  field.readOnly ? "read-only" : "",
                ]
                  .filter(Boolean)
                  .join(",");
                return `${field.path} (${field.label}; ${field.control}; ${flags}${options}${max}${field.hint ? `; petunjuk=${field.hint}` : ""})`;
              })
              .join(", ")}.`,
            "- Jika kolom diblokir atau invalid, jelaskan kolom itu saja; kolom lain yang berhasil tetap tersimpan.",
            '- Rujukan seperti "bagian ini" hanya memakai fokus formulir; jangan menganggap fokus sebagai izin mengubah kolom lain.',
            Object.keys(input.form.documents).length > 0
              ? `- Dokumen persyaratan tersimpan: ${Object.entries(input.form.documents)
                  .map(([key, document]) => `${key} (${document.displayName})`)
                  .join(", ")}. Isi dokumen tidak tersedia tanpa izin baca terpisah.`
              : "",
          ]
            .filter(Boolean)
            .join("\n")
        : "",
      skillInstructions,
      publicFacts,
      !active
        ? [
            "## Aturan wajib penawaran layanan",
            '- Bila warga menyatakan niat memakai layanan (mengajukan layanan, mengecek status, atau melacak tiket) dan search_services mengembalikan hasil, WAJIB panggil offer_service untuk item pertama pada giliran yang sama. Jangan membalas dengan daftar kandidat atau pertanyaan "instansi mana"; kartu tawaran sendiri yang meminta persetujuan warga.',
            '- Kata "permohonan" dan "keberatan" pada permintaan status menunjuk kandidat status yang deskripsinya memuat istilah tersebut; jangan menawarkan layanan status izin atau kependudukan yang hanya cocok pada kata umum "status" atau "pengajuan".',
          ].join("\n")
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  private async liveForm(conversationId: string, bindingHash: string): Promise<FormState | null> {
    const state = await this.forms
      .formState({ conversationId, bindingHash, includeSecrets: false })
      .catch(() => null);
    const parsed = formStateSchema.safeParse(state);
    return parsed.success ? parsed.data : null;
  }

  private formAssistInstruction(input: {
    action: "draft" | "formalize" | "shorten" | "explain" | "read_document";
    fieldKey: string;
    text?: string | undefined;
  }): string {
    if (input.action === "read_document") {
      return `\n\n[Warga memberi izin membaca dokumen persyaratan ${input.fieldKey} untuk membantu mengisi formulir. Panggil read_form_document untuk field tersebut, gunakan hanya data yang benar-benar terbaca, lalu edit_form_fields untuk kolom yang diizinkan. Jangan menyalin isi dokumen ke balasan chat; minta warga memeriksa isian. Jika dokumen belum siap atau tidak dapat dibaca, jelaskan bahwa pengisian manual tetap tersedia.]`;
    }
    const actionLabel: Record<"draft" | "formalize" | "shorten" | "explain", string> = {
      draft: "Bantu tulis",
      formalize: "Perbaiki bahasa menjadi lebih formal",
      shorten: "Persingkat",
      explain: "Jelaskan kolom",
    };
    return `\n\n[Permintaan bantuan formulir: ${actionLabel[input.action]} untuk field ${input.fieldKey}. Panggil get_form_state, gunakan informasi yang diberikan warga, lalu edit_form_fields. Jika fakta kurang, tanyakan; jangan mengarang. Nyatakan perubahan tersimpan hanya bila tool mengonfirmasinya.${input.text ? ` Catatan warga: ${input.text}` : ""}]`;
  }

  private initialControl(): RunControl {
    return {
      knowledgeResults: [],
      knowledgeBudget: {
        roundsRemaining: this.config.KNOWLEDGE_MAX_ROUNDS,
        spaces: new Set<string>(),
        callsRemaining: this.config.KNOWLEDGE_MAX_CALLS,
        deadline: Date.now() + this.config.KNOWLEDGE_DEADLINE_MS,
        cache: new Map(),
      },
      knowledgeCalls: 0,
      streamedChars: 0,
      handoff: null,
      operationId: null,
      pendingPrompt: null,
      publicState: null,
      mutationResult: null,
      serviceEnded: false,
      serviceFailure: null,
      serviceFailurePreviousName: null,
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
    bindingHash: string;
    agentId: string;
    institutionId: string | null;
    userMessage?: string | null | undefined;
    activeService: ActiveService | null;
    activationVersion: number;
    plan: ServicePlanItem[];
    correlationId: string;
    signal: AbortSignal;
    control: RunControl;
    sink: TurnSink;
    gate: GateState;
    availableAttachments: LoadedAttachment[];
    turnId: string;
    form: FormState | null;
  }): {
    agent: Agent;
    servers: ReturnType<AgentMcpLoader["mcpServer"]>[];
    submitToolNames: Set<string>;
    writerInstructions: string;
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
    const platformTools: ReturnType<typeof sdkTool>[] = [];

    platformTools.push(
      sdkTool({
        name: "knowledge_search",
        description:
          "WAJIB dipanggil lebih dahulu untuk pertanyaan atau permintaan faktual tentang persyaratan, prosedur, berkas, menu, kode, biaya, aturan, atau cara resmi. Gunakan pertanyaan lengkap warga dan salin semua istilah pentingnya; satu panggilan menangani multi-sumber, rantai prasyarat, dan beberapa kebutuhan sekaligus. Panggil ulang hanya jika hasil pertama belum menjawab dan anggaran masih tersedia. Hasil internal memuat status, bagian klaim tervalidasi dengan idKlaim, ID bukti, sitasi dan kebutuhan yang belum terjawab. Tidak ada jawaban akhir yang dikirim ke warga dari tool ini. Pilih bagian/urutan dengan menulis penanda [[idKlaim]] yang persis, atau jelaskan keterbatasannya; jangan pernah memakai ID layanan atau [[UUID]] sebagai penanda sitasi. Jika status no_evidence untuk pertanyaan katalog/perbedaan layanan, gunakan list_services atau search_services dan fakta operasional publiknya; jawaban katalog tidak memerlukan sitasi.",
        parameters: z.object({ query: z.string().min(1).max(2_000) }).strict(),
        execute: async ({ query }) => {
          try {
            const result = await this.executeKnowledgeSearch({
              query,
              spaces: input.spaces,
              institutionId: input.institutionId,
              correlationId: input.correlationId,
              signal: input.signal,
              conversationId: input.conversationId,
              turnId: input.turnId,
              control,
              sink,
            });
            return JSON.stringify(result);
          } catch (error) {
            if (error instanceof KnowledgeRetrievalError && error.code === "SCOPE_VIOLATION") {
              throw error;
            }
            return JSON.stringify({
              status: "unavailable",
              sections: [],
              unanswered: [],
              message:
                "Pencarian sumber resmi sedang tidak tersedia. Jangan mengarang fakta; jelaskan keterbatasan dan tawarkan bantuan petugas bila perlu.",
            });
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

    const searchParameters = z
      .object({
        query: z.string().trim().min(1).max(200),
        limit: z.coerce.number().int().min(1).max(25).default(8),
      })
      .strict();
    const searchExecute = async ({ query, limit }: { query: string; limit: number }) => {
      try {
        const results: SkillSearchResult[] = await this.skills.search({
          agentId: input.agentId,
          institutionId: input.institutionId,
          query,
          limit,
        });
        await this.services.recordServedCandidates(
          input.conversationId,
          results.map((result) => result.id),
        );
        return JSON.stringify({
          scope: {
            institutionId: input.institutionId,
            allInstitutions: input.institutionId === null,
          },
          complete: false,
          items: results,
          note:
            results.length === 0
              ? "Tidak ada layanan yang cocok. Tanyakan kebutuhan warga dengan lebih spesifik."
              : "Hasil sudah terurut dari kandidat paling relevan dan berbobot, bukan daftar lengkap. Jika item pertama cocok dengan maksud warga, gunakan item pertama untuk offer_service tanpa meminta warga memilih di antara kandidat lain yang hanya cocok pada kata umum. Gunakan list_services bila perlu menyatakan seluruh katalog.",
        });
      } catch {
        this.emitTool(sink, "search_services", "failed");
        return JSON.stringify({
          scope: {
            institutionId: input.institutionId,
            allInstitutions: input.institutionId === null,
          },
          complete: false,
          items: [],
          error: "SERVICE_SEARCH_UNAVAILABLE",
          message: "Pencarian layanan sedang tidak tersedia. Coba lagi nanti.",
        });
      }
    };
    platformTools.push(
      sdkTool({
        name: "search_services",
        description:
          "Cari kandidat layanan publik dengan peringkat berbobot berdasarkan nama atau kebutuhan warga. Item pertama adalah kandidat paling relevan. Gunakan hanya untuk menemukan layanan yang akan dipilih atau ditawarkan, bukan untuk menjawab pertanyaan prosedur, syarat, berkas, menu, kode, biaya, atau aturan; untuk itu wajib knowledge_search lebih dahulu. Hasil memuat ID publik, nama, instansi, koneksi, ringkasan dan fakta operasional publik. serviceId dan skillId hanya untuk argumen tool; saat menjawab warga sebutkan nama layanan dan instansi, jangan pernah menyalin atau menampilkan ID layanan dalam bentuk apa pun, termasuk [[UUID]]. Untuk informasi katalog jawab tanpa sitasi; penanda [[idKlaim]] hanya boleh berasal dari knowledge_search. Bukan daftar lengkap; gunakan list_services untuk seluruh katalog.",
        parameters: searchParameters,
        execute: searchExecute,
      }),
    );

    platformTools.push(
      sdkTool({
        name: "list_services",
        description:
          "Daftar katalog layanan terbit dengan urutan stabil dan halaman berikutnya. Ikuti cursor sampai nextCursor null sebelum menyatakan daftar lengkap. Jangan memakai daftar ini untuk menyimpulkan niat mengajukan. serviceId dan skillId hanya untuk argumen tool; saat menjawab warga sebutkan nama layanan dan instansi, jangan menyalin atau menampilkan ID layanan dalam bentuk apa pun, termasuk [[UUID]]. Untuk informasi katalog jawab tanpa sitasi; penanda [[idKlaim]] hanya boleh berasal dari knowledge_search.",
        parameters: z
          .object({
            cursor: z.string().trim().min(1).max(80).optional().nullable(),
            limit: z.coerce.number().int().min(1).max(100).default(20),
          })
          .strict(),
        execute: async ({ cursor, limit }) => {
          try {
            const page = await this.skills.list({
              agentId: input.agentId,
              institutionId: input.institutionId,
              cursor: cursor ?? null,
              limit,
            });
            await this.services.recordServedCandidates(
              input.conversationId,
              page.items.map((item) => item.id),
            );
            return JSON.stringify({ ...page, complete: page.nextCursor === null });
          } catch {
            this.emitTool(sink, "list_services", "failed");
            return JSON.stringify({
              scope: {
                institutionId: input.institutionId,
                allInstitutions: input.institutionId === null,
              },
              items: [],
              nextCursor: null,
              complete: false,
              error: "SERVICE_LIST_UNAVAILABLE",
              message: "Daftar layanan sedang tidak tersedia. Jangan mengklaim daftar lengkap.",
            });
          }
        },
      }),
    );

    platformTools.push(
      sdkTool({
        name: "plan_services",
        description:
          "Simpan urutan kebutuhan layanan yang disepakati warga. Gunakan setelah warga menyebut beberapa kebutuhan dan memilih urutan. Minimal dua layanan. Panggil ulang dengan urutan baru untuk menunda, melewati, atau mengubah urutan. Rencana tidak membuka akses; setiap layanan tetap memerlukan offer_service dan persetujuan warga.",
        parameters: z.object({ serviceIds: z.array(z.uuid()).min(2).max(8) }).strict(),
        execute: async ({ serviceIds }) => {
          const unique = [...new Set(serviceIds)];
          if (unique.length < 2) {
            return "[Rencana memerlukan minimal dua layanan yang berbeda.]";
          }
          const entries: Array<{ skillId: string; serviceName: string; institution: string }> = [];
          for (const serviceId of unique) {
            const entry = await this.skills.loadEntry({
              agentId: input.agentId,
              institutionId: input.institutionId,
              skillId: serviceId,
            });
            if (!entry) {
              return "[Salah satu layanan tidak lagi tersedia. Cari ulang layanan sebelum menyusun rencana.]";
            }
            if (
              !(await this.services.wasServed(
                input.conversationId,
                entry.skillId,
                entry.connectionId,
              ))
            ) {
              return `[Layanan ${entry.name} belum disajikan pada percakapan ini. Tampilkan kandidat melalui list_services atau search_services terlebih dahulu.]`;
            }
            entries.push({
              skillId: entry.skillId,
              serviceName: entry.name,
              institution: entry.institutionName,
            });
          }
          try {
            const plan = await this.services.replacePlan({
              conversationId: input.conversationId,
              entries,
            });
            return JSON.stringify(
              plan.map((item) => ({
                position: item.position + 1,
                serviceName: item.serviceName,
                institution: item.institution,
                status: item.status,
              })),
            );
          } catch {
            this.emitTool(sink, "plan_services", "failed");
            return "[Rencana layanan belum dapat disimpan. Coba lagi.]";
          }
        },
      }),
    );

    platformTools.push(
      sdkTool({
        name: "offer_service",
        description:
          'Tawarkan satu layanan kepada warga menggunakan serviceId publik dari search_services. serviceId dan skillId hanya untuk argumen tool; jangan pernah menyalin atau menampilkan ID layanan dalam bentuk apa pun kepada warga, termasuk [[UUID]]—sebutkan nama layanan dan instansi. Jika ada layanan lain yang sedang aktif, tanyakan apakah warga ingin beralih. Jika tool mengembalikan { ok: false, code: "SERVICE_UNREACHABLE" }, sampaikan kegagalannya kepada warga tanpa kode teknis, sebut layanan yang terdampak dan layanan sebelumnya yang tetap aktif, lalu tawarkan percobaan ulang.',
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
          if (
            !(await this.services.wasServed(
              input.conversationId,
              entry.skillId,
              entry.connectionId,
            ))
          ) {
            this.emitTool(sink, "offer_service", "failed");
            return `[Layanan ${entry.name} belum disajikan pada percakapan ini. Tampilkan kandidat melalui list_services atau search_services terlebih dahulu.]`;
          }
          if (input.activeService?.skillId === entry.skillId) {
            return `[Layanan ${entry.name} sudah aktif. Lanjutkan percakapan layanan ini.]`;
          }
          const probe = await this.mcp.probeService(entry);
          if (!probe.ok) {
            const failure: ServiceUnavailableResult = {
              ok: false,
              code: "SERVICE_UNREACHABLE",
              serviceName: entry.name,
              institutionName: entry.institutionName,
              stage: probe.stage,
              reason: probe.reason,
              retryable: probe.retryable,
            };
            control.serviceFailure = failure;
            control.serviceFailurePreviousName = input.activeService?.name ?? null;
            this.logger.warn(
              JSON.stringify({
                event: "service_probe_failed",
                tool: "offer_service",
                conversationId: input.conversationId,
                turnId: input.turnId,
                serviceName: entry.name,
                institutionName: entry.institutionName,
                stage: probe.stage,
                reason: probe.reason,
                retryable: probe.retryable,
                technicalCode: probe.technicalCode,
              }),
            );
            this.emitTool(sink, "offer_service", "failed");
            return JSON.stringify(failure);
          }
          try {
            const offer = await this.services.createOffer({
              conversationId: input.conversationId,
              turnId: input.turnId,
              entry,
              activationVersion: input.activationVersion,
              switchingFrom: input.activeService,
            });
            const prompt: PromptDescriptor = serviceOfferPrompt(offer, input.activeService);
            control.pendingPrompt = prompt;
            control.operationId = null;
            control.publicState = "awaiting_confirmation";
            if (input.plan.some((item) => item.skillId === entry.skillId)) {
              await this.services.setPlanStatus({
                conversationId: input.conversationId,
                skillId: entry.skillId,
                status: "offered",
              });
            }
            sink.emit({ version: 1, type: "state", state: control.publicState });
            sink.emit({ version: 1, type: "prompt", prompt });
            return `[Tawaran layanan ${entry.name} dari ${entry.institutionName} sudah ditampilkan. Tunggu keputusan warga; jangan menjalankan tool layanan ini sebelum disetujui.]`;
          } catch (error) {
            const code =
              isRecord(error) && typeof error["code"] === "string" ? error["code"] : undefined;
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
            "Akhiri layanan aktif hanya setelah warga secara jelas meminta mengakhiri atau menutup layanan ini. Jangan panggil untuk pertanyaan cara mengakhiri, larangan mengakhiri, atau maksud yang ambigu. Tool ini tidak mengirim atau membatalkan pengajuan.",
          parameters: z.object({}).strict(),
          execute: async () => {
            if (control.serviceEnded) {
              return "[Layanan sudah diakhiri. Jangan mengubah status lagi.]";
            }
            const activeService = input.activeService;
            if (!activeService) {
              return "[Tidak ada layanan aktif yang dapat diakhiri.]";
            }
            const serviceLabel = `Layanan ${activeService.name} dari ${activeService.institution}`;
            let closed = false;
            try {
              const endedVersion = await this.services.end(input.conversationId);
              if (typeof endedVersion === "number" && endedVersion <= 0) {
                const current = await this.services.loadState(input.conversationId);
                closed = current.active === null;
              } else {
                closed = true;
              }
            } catch (error) {
              try {
                const current = await this.services.loadState(input.conversationId);
                closed = current.active === null;
              } catch {
                closed = false;
              }
              if (!closed) {
                this.logger.warn(
                  JSON.stringify({
                    event: "service_end_failed",
                    conversationId: input.conversationId,
                    turnId: input.turnId,
                    serviceName: activeService.name,
                    institutionName: activeService.institution,
                    error: error instanceof Error ? error.message : String(error),
                  }),
                );
              }
            }
            if (!closed) {
              this.emitTool(sink, "end_service", "failed");
              return `[Penutupan ${serviceLabel} belum berhasil dan layanan masih aktif. Jangan menyatakan layanan sudah diakhiri. Pertahankan layanan aktif dan formulir, jelaskan kegagalan, lalu tawarkan warga mencoba lagi.]`;
            }

            control.serviceEnded = true;
            control.pendingPrompt = null;
            let planUpdated = true;
            const endedSkillId = activeService.skillId;
            if (input.plan.some((item) => item.skillId === endedSkillId)) {
              try {
                await this.services.setPlanStatus({
                  conversationId: input.conversationId,
                  skillId: endedSkillId,
                  status: "completed",
                });
              } catch (error) {
                planUpdated = false;
                this.logger.warn(
                  JSON.stringify({
                    event: "service_plan_status_update_failed",
                    conversationId: input.conversationId,
                    turnId: input.turnId,
                    skillId: endedSkillId,
                    error: error instanceof Error ? error.message : String(error),
                  }),
                );
              }
            }
            control.publicState = "active";
            sink.emit({ version: 1, type: "state", state: "active" });
            return planUpdated
              ? `[${serviceLabel} sudah diakhiri dan penutupan sesi tersimpan. Akses instansi ditutup, kartu layanan serta formulir layanan lama ditutup, dan pengajuan yang sudah dikirim tidak dibatalkan atau dikirim ulang. Sampaikan kepada warga bahwa layanan sudah diakhiri dan ia dapat mencari layanan lain di chat ini.]`
              : `[${serviceLabel} sudah diakhiri dan penutupan sesi tersimpan. Pembaruan status rencana layanan gagal, tetapi tidak mengubah hasil penutupan sesi. Akses instansi ditutup dan warga dapat mencari layanan lain di chat ini.]`;
          },
        }),
      );
    }

    if (input.form?.aiHelp) {
      platformTools.push(
        sdkTool({
          name: "get_form_state",
          description:
            "Baca skema formulir layanan aktif: path, label, tipe kontrol, opsi sah, petunjuk, batas panjang, izin tulis AI efektif, nilai non-sensitif, dan status dokumen. Nilai sensitif yang tersimpan tidak disertakan.",
          parameters: z
            .object({
              includeSecrets: z.boolean().default(false),
            })
            .strict(),
          execute: async () => {
            const state = await this.forms
              .formState({
                conversationId: input.conversationId,
                bindingHash: input.bindingHash,
                draftId: input.form?.draftId ?? null,
                includeSecrets: false,
              })
              .catch(() => null);
            return state
              ? JSON.stringify(state)
              : "[Tidak ada formulir aktif. Minta warga membuka formulir layanan.]";
          },
        }),
        sdkTool({
          name: "read_form_document",
          description:
            "Baca dokumen persyaratan formulir hanya setelah warga memberi izin spesifik. Kembalikan teks yang terbaca bila tersedia. Jangan menyalin isi dokumen ke jawaban chat.",
          parameters: z
            .object({
              fieldKey: z.string().min(1).max(80),
            })
            .strict(),
          execute: async ({ fieldKey }) => {
            try {
              const result = await this.forms.readDocument({
                conversationId: input.conversationId,
                bindingHash: input.bindingHash,
                draftId: input.form?.draftId ?? "",
                fieldKey,
              });
              return JSON.stringify(result);
            } catch (error) {
              const code = error instanceof AppError ? error.code : "FORM_DOCUMENT_READ_FAILED";
              return JSON.stringify({
                status: "blocked",
                code,
                message:
                  "Dokumen tidak dapat dibaca. Minta izin warga atau lanjutkan pengisian manual.",
              });
            }
          },
        }),
        sdkTool({
          name: "edit_form_fields",
          description:
            "Satu jalur pengisian formulir. Simpan semua kolom yang diizinkan untuk draf penuh, atau hanya kolom yang diminta untuk revisi terbatas. Gunakan fakta dari warga atau dokumen yang izin bacanya sudah diberikan. Setiap kolom divalidasi terpisah; kolom yang berhasil tetap tersimpan walau kolom lain diblokir.",
          parameters: z
            .object({
              changes: z
                .array(
                  z
                    .object({
                      fieldKey: z.string().min(1).max(200),
                      value: z.union([z.string().max(20_000), z.number(), z.boolean(), z.null()]),
                    })
                    .strict(),
                )
                .min(1)
                .max(200),
            })
            .strict(),
          execute: async ({ changes }) => {
            const form = input.form;
            if (!form || !form.aiHelp || form.frozen) {
              return JSON.stringify({
                savedFields: [],
                rejected: changes.map(({ fieldKey }) => ({
                  fieldKey,
                  code: form?.frozen ? "FORM_DRAFT_FROZEN" : "FORM_AI_DISABLED",
                  message: "Bantuan AI untuk formulir ini tidak dapat menyimpan perubahan.",
                })),
              });
            }
            try {
              const result = await this.forms.patchAi({
                conversationId: input.conversationId,
                bindingHash: input.bindingHash,
                draftId: form.draftId,
                baseRevision: form.revision,
                changes,
              });
              form.revision = result.revision;
              return JSON.stringify(result);
            } catch (error) {
              const code = error instanceof AppError ? error.code : "FORM_FIELD_SAVE_FAILED";
              return JSON.stringify({
                revision: form.revision,
                savedFields: [],
                rejected: changes.map(({ fieldKey }) => ({
                  fieldKey,
                  code,
                  message:
                    code === "FORM_DRAFT_REVISION_CONFLICT"
                      ? "Isian berubah di tab lain. Muat ulang formulir lalu coba lagi."
                      : "Isian belum tersimpan. Minta warga memeriksa formulir.",
                })),
              });
            }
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
        const review = tool.reviewMetadata;
        if (!review || !tool.validationTool || !tool.reconcileTool) return [];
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
      if (draftShape === "payload_documents") {
        const properties = optionalRecordOf(jsonSchema["properties"]);
        if (properties) {
          for (const field of review.fields) {
            if (field.path.includes(".") || properties[field.path]) continue;
            properties[field.path] = { type: "string", description: field.label };
          }
        }
      }
      const parameters = z.fromJSONSchema(jsonSchema);
      const parametersSchema = sdkJsonObjectSchema(jsonSchema);
      const validationTool = tool.validationTool;
      if (!validationTool) continue;
      const prepTool = sdkTool({
        name: platformToolName,
        description: `Siapkan ${review.serviceName} untuk ${tool.connectionName}. Panggil segera setelah data warga tersedia; jika isian valid tetapi berkas wajib belum dipilih, minta berkas lalu panggil tool ini lagi dengan pasangan attachmentId dan fieldKey yang persis. Platform memvalidasi draf, memeriksa kepemilikan berkas, meminta izin berbagi, menampilkan review, lalu menunggu keputusan warga sebelum mengirim.`,
        parameters: parametersSchema,
        execute: async (raw: unknown) => {
          if (input.form) return "[Arahkan warga menggunakan tombol pengiriman di formulir.]";
          if (!toolAllowed(tool.connectionId, tool.name)) {
            this.emitTool(sink, platformToolName, "failed");
            return "[Akses layanan sudah berubah. Minta warga memilih layanan kembali sebelum melanjutkan.]";
          }
          const parsed = parameters.safeParse(raw);
          if (!parsed.success) {
            return JSON.stringify({
              status: "invalid_arguments",
              issues: parsed.error.issues.map((issue) => ({
                path: issue.path.join("."),
                message: issue.message,
              })),
              message: "Argumen tool belum sah. Perbaiki hanya field yang dilaporkan.",
            });
          }
          const data = recordOf(parsed.data);
          const existingOperation = activeEntry
            ? await this.operations.active(input.conversationId, activeEntry.skillId)
            : null;
          const requestedAttachments =
            requestedAttachmentsSchema.safeParse(data["attachments"]).data ?? [];
          const attachmentIssues: string[] = [];
          const seenAttachmentIds = new Set<string>();
          const seenFieldKeys = new Set<string>();
          for (const attachment of requestedAttachments) {
            if (!attachment.fieldKey || !Object.hasOwn(tool.documentPolicy, attachment.fieldKey)) {
              attachmentIssues.push(
                `fieldKey ${attachment.fieldKey || "(kosong)"} bukan dokumen layanan ini.`,
              );
              continue;
            }
            if (seenAttachmentIds.has(attachment.attachmentId)) {
              attachmentIssues.push("Satu berkas dipilih lebih dari sekali.");
              continue;
            }
            if (seenFieldKeys.has(attachment.fieldKey)) {
              attachmentIssues.push(
                `Dokumen ${attachment.fieldKey} dipilih dengan lebih dari satu berkas. Minta warga memilih satu.`,
              );
              continue;
            }
            const available = input.availableAttachments.find(
              (candidate) => candidate.id === attachment.attachmentId,
            );
            if (!available) {
              attachmentIssues.push(
                `Berkas ${attachment.attachmentId} bukan lampiran percakapan ini. Jangan mengganti ID secara diam-diam; minta warga memilih ulang.`,
              );
              continue;
            }
            if (available.contextState !== "ready") {
              attachmentIssues.push(
                `${available.displayName} belum siap; minta warga mengganti atau menunggu pemrosesan.`,
              );
              continue;
            }
            seenAttachmentIds.add(attachment.attachmentId);
            seenFieldKeys.add(attachment.fieldKey);
          }
          if (attachmentIssues.length > 0) {
            this.emitTool(sink, platformToolName, "failed");
            return JSON.stringify({
              status: "attachment_mapping_invalid",
              issues: attachmentIssues,
              message:
                "Pasangan berkas dan kolom belum sah. Minta warga menentukan berkas untuk kolom yang tepat.",
            });
          }
          let selected = documentsFromAttachments({
            policy: tool.documentPolicy,
            attachments: requestedAttachments,
          });
          if (selected.length === 0) {
            const existingAttachments = (existingOperation?.attachments ?? []).filter(
              (attachment) =>
                Object.hasOwn(tool.documentPolicy, attachment.fieldKey) &&
                input.availableAttachments.some(
                  (available) =>
                    available.id === attachment.attachmentId && available.contextState === "ready",
                ),
            );
            if (existingAttachments.length > 0) {
              selected = existingAttachments.map((attachment) => ({
                attachmentId: attachment.attachmentId,
                fieldKey: attachment.fieldKey,
              }));
            }
          }
          const selectedKeys = new Set(selected.map((attachment) => attachment.fieldKey));
          const previousPayload =
            existingOperation !== null ? this.operationPayload(existingOperation) : {};
          const draftPayload =
            draftShape === "payload_documents"
              ? {
                  ...previousPayload,
                  ...Object.fromEntries(
                    review.fields
                      .map((field) => field.path)
                      .filter((path) => !path.includes(".") && data[path] !== undefined)
                      .map((path) => [path, data[path]]),
                  ),
                  ...(optionalRecordOf(data["payload"]) ?? {}),
                }
              : {
                  ...previousPayload,
                  ...Object.fromEntries(
                    Object.entries(data).filter(
                      ([key]) => key !== "attachments" && key !== "payload",
                    ),
                  ),
                };
          const missingDocuments = review.documents
            .filter((document) => document.required && !selectedKeys.has(document.fieldKey))
            .map((document) => document.label);
          if (missingDocuments.length > 0) {
            try {
              const preliminary = normalizeValidation(
                recordOf(
                  await this.mcp.call(
                    transaction.connection,
                    validationTool,
                    draftShape === "payload_documents"
                      ? { payload: draftPayload, documents: [] }
                      : draftPayload,
                  ),
                ),
              );
              if (preliminary.missingFields.length > 0 || preliminary.issues.length > 0) {
                this.emitTool(sink, platformToolName, "failed");
                return `[Isian ${review.serviceName} belum valid. Field kurang atau salah: ${
                  preliminary.missingFields.join(", ") || "-"
                }. ${preliminary.issues.join(" ")} Jangan minta berkas sebelum isian diperbaiki.]`;
              }
              this.emitTool(sink, platformToolName, "succeeded");
              return `[Isian ${review.serviceName} valid. Dokumen wajib belum dipilih: ${missingDocuments.join(
                ", ",
              )}. Minta warga memilih berkas tersebut dari percakapan, lalu panggil tool ini lagi dengan attachments.]`;
            } catch {
              this.emitTool(sink, platformToolName, "failed");
              return "[Pemeriksaan isian sedang tidak tersedia. Sampaikan kegagalan yang dapat dicoba ulang.]";
            }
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
          const validationArgs =
            draftShape === "payload_documents"
              ? {
                  payload: draftPayload,
                  documents: selected.map((attachment) => attachment.fieldKey),
                }
              : draftPayload;
          const validation = normalizeValidation(
            recordOf(
              await this.mcp.call(
                transaction.connection,
                validationTool,
                draftShape === "payload_documents"
                  ? {
                      payload: draftPayload,

                      documents: [],
                    }
                  : validationArgs,
              ),
            ),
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
          await this.operations.saveDraft({
            conversationId: input.conversationId,
            turnId: input.turnId,
            operation: tool.name,
            payload: draftShape === "payload_documents" ? { payload: draftPayload } : draftPayload,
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
          const operation = await this.operations.active(
            input.conversationId,
            activeEntry?.skillId ?? null,
          );
          if (!operation) throw new Error("OPERATION_SAVE_NOT_FOUND");
          if (activeEntry && input.plan.some((item) => item.skillId === activeEntry.skillId)) {
            await this.services.setPlanStatus({
              conversationId: input.conversationId,
              skillId: activeEntry.skillId,
              status: "active",
              operationId: operation.id,
              operationKind: "draft",
            });
          }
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
      });
      platformTools.push(prepTool);
    }

    if (activeEntry && transactionTools.length > 0) {
      const transaction = transactionTools.at(0);
      if (!transaction) {
      } else {
        platformTools.push(
          sdkTool({
            name: "update_draft_field",
            description:
              "Perbarui satu field pada draf layanan aktif tanpa mengubah berkas. Gunakan untuk koreksi seperti nomor KK yang keliru. Jangan gunakan untuk mengirim pengajuan; platform akan menampilkan review baru.",
            parameters: z
              .object({
                fieldKey: z.string().min(1).max(80),
                value: z.union([z.string().max(5_000), z.number(), z.boolean()]),
              })
              .strict(),
            execute: async ({ fieldKey, value }) => {
              if (!toolAllowed(transaction.connection.id, transaction.tool.name)) {
                return "[Akses layanan sudah berubah. Minta warga memilih layanan kembali.]";
              }
              if (
                !transaction.review.fields.some(
                  (field) => field.path === fieldKey || field.path.split(".").at(-1) === fieldKey,
                )
              ) {
                return `[Field ${fieldKey} tidak dikenal pada layanan ini.]`;
              }
              if (input.form) {
                return "[Gunakan edit_form_fields untuk kolom formulir yang diizinkan.]";
              }
              const existing = await this.operations.active(
                input.conversationId,
                activeEntry.skillId,
              );
              if (!existing) return "[Belum ada draf yang dapat diperbarui.]";
              if (
                !transaction.review.fields.some(
                  (field) => field.path === fieldKey || field.path.split(".").at(-1) === fieldKey,
                )
              ) {
                return `[Field ${fieldKey} tidak dikenal pada layanan ini.]`;
              }
              const payload = {
                ...this.operationPayload(existing),
                [fieldKey]: value,
              };
              const attachments = existing.attachments.filter((attachment) =>
                input.availableAttachments.some(
                  (available) => available.id === attachment.attachmentId,
                ),
              );
              try {
                const draftValidationTool = transaction.tool.validationTool;
                if (!draftValidationTool) throw new Error("VALIDATION_TOOL_MISSING");
                const validation = normalizeValidation(
                  recordOf(
                    await this.mcp.call(
                      transaction.connection,
                      draftValidationTool,
                      transaction.draftShape === "payload_documents"
                        ? { payload, documents: [] }
                        : payload,
                    ),
                  ),
                );
                if (validation.missingFields.length > 0 || validation.issues.length > 0) {
                  return `[Isian belum valid. Field kurang atau salah: ${
                    validation.missingFields.join(", ") || "-"
                  }. ${validation.issues.join(" ")}]`;
                }
                await this.operations.saveDraft({
                  conversationId: input.conversationId,
                  turnId: input.turnId,
                  operation: transaction.tool.name,
                  payload: transaction.draftShape === "payload_documents" ? { payload } : payload,
                  attachments,
                  validation: validation.raw,
                  valid: true,
                  state: "awaiting_consent",
                  resetConsent: true,
                  connectionId: transaction.connection.id,
                  operationClass: "transaction",
                  reviewMetadata: transaction.review,
                  institutionName: transaction.connection.name,
                  serviceName: transaction.review.serviceName,
                  expiresAt: new Date(Date.now() + transaction.review.expiresInSeconds * 1_000),
                  skillId: activeEntry.skillId,
                  skillRevisionId: activeEntry.revisionId,
                  activationVersion: input.activationVersion,
                });
                const operation = await this.operations.active(
                  input.conversationId,
                  activeEntry.skillId,
                );
                if (!operation) return "[Draf tidak dapat dimuat setelah pembaruan.]";
                const fields = reviewFields({
                  metadata: transaction.review,
                  payload,
                });
                const attachmentSummaries = operation.attachments.flatMap((attachment) => {
                  const available = input.availableAttachments.find(
                    (candidate) => candidate.id === attachment.attachmentId,
                  );
                  if (!available) return [];
                  const descriptor = transaction.review.documents.find(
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
                const prompt: PromptDescriptor = {
                  kind: "review_consent",
                  consentId: operation.consent_id ?? operation.confirmation_id ?? randomUUID(),
                  operation: transaction.tool.name,
                  reviewVersion: operation.review_version,
                  institution: transaction.connection.name,
                  service: transaction.review.serviceName,
                  action: transaction.review.action,
                  consequence: transaction.review.consequence,
                  operationId: operation.id,
                  expiresAt: operation.expires_at?.toISOString(),
                  documents: transaction.review.documents,
                  fields,
                  attachments: attachmentSummaries,
                };
                control.operationId = operation.id;
                control.pendingPrompt = prompt;
                control.publicState = "awaiting_consent";
                sink.emit({ version: 1, type: "state", state: control.publicState });
                sink.emit({ version: 1, type: "prompt", prompt });
                return `[Field ${fieldKey} diperbarui dan validasi ulang berhasil. Review baru sudah ditampilkan; minta warga memeriksa kartu yang sah.]`;
              } catch {
                return "[Pembaruan draf gagal. Minta warga mencoba lagi tanpa mengirim pengajuan.]";
              }
            },
          }),
        );
      }
    }

    const servers = input.connections
      .filter((connection) => connection.readOnlyTools.length > 0)
      .map((connection) => this.mcp.mcpServer(connection));

    const instructions = this.compileInstructions({
      agent: input.agent,
      catalog: input.catalog,
      tools: toolsForInstructions,
      activeService: input.activeService,
      plan: input.plan,
      form: input.form,
    });
    const agent = new Agent({
      name: "gov-conversation-agent",
      instructions,
      model: govAgentModelInstance(),
      modelSettings: {
        temperature: 0,
        parallelToolCalls: false,
        toolChoice: "auto",
      },
      tools: platformTools,
      mcpServers: servers,
      mcpConfig: {
        errorFunction: ({ error }) => {
          const toolName = mcpErrorToolName(error);
          this.emitTool(sink, toolName, "failed");
          return JSON.stringify({
            status: "tool_unavailable",
            tool: toolName,
            message:
              "Tool instansi tidak tersedia atau nama tidak cocok persis dengan daftar aktif. Gunakan nama tool yang tampil, jangan menebak, dan sampaikan kegagalan yang dapat dicoba ulang.",
          });
        },
      },
    });
    return {
      agent,
      servers,
      submitToolNames: new Set(transactionTools.map((transaction) => transaction.platformToolName)),
      writerInstructions: `${input.agent.instructions}\n\n${ANSWER_WRITER_RULES}`,
    };
  }

  private async executeKnowledgeSearch(input: {
    query: string;
    spaces: string[];
    institutionId: string | null;
    correlationId: string;
    signal: AbortSignal;
    conversationId: string;
    turnId: string;
    control: RunControl;
    sink: TurnSink;
  }): Promise<KnowledgeToolResult> {
    const { control } = input;
    const callIndex = control.knowledgeCalls + 1;
    control.knowledgeCalls += 1;
    try {
      const result = await this.retrieval.answer({
        knowledgeSpaceIds: input.spaces,
        query: input.query,
        correlationId: input.correlationId,
        institutionId: input.institutionId,
        signal: input.signal,
        budget: control.knowledgeBudget,
      });
      const sections: KnowledgeSection[] = result.sections.map((section, sectionIndex) => {
        const sectionId = `K${String(callIndex)}.${String(sectionIndex + 1)}`;
        return {
          id: sectionId,
          heading: section.heading,
          claims: section.claims.map((claim, claimIndex) => ({
            id: `${sectionId}.${String(claimIndex + 1)}`,
            text: claim.text,
            evidenceIds: claim.evidenceIds,
            citations: claim.citations,
          })),
        };
      });
      const toolResult: KnowledgeToolResult = {
        status: result.status,
        sections,
        unanswered: result.unanswered,
        ...(sections.length === 0
          ? {
              message:
                result.status === "budget_exhausted"
                  ? result.text
                  : result.status === "partial"
                    ? "Sebagian pertanyaan belum didukung bukti terbit. Sampaikan bagian yang terbukti dan bagian yang belum dapat dipastikan."
                    : NO_EVIDENCE_TEXT,
            }
          : {}),
      };
      control.knowledgeResults.push(toolResult);
      const { needs, ...counters } = result.diagnostics;
      this.logger.log(
        JSON.stringify({
          event: "knowledge_retrieval",
          conversationId: input.conversationId,
          turnId: input.turnId,
          toolCall: callIndex,
          ...counters,
          needs: needs.map(({ id, status, evidence }) => ({ id, status, evidence })),
        }),
      );
      return toolResult;
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? (error as { code?: unknown }).code : undefined;
      if (code === "SCOPE_VIOLATION") {
        const toolResult: KnowledgeToolResult = {
          status: "forbidden",
          sections: [],
          unanswered: [],
          message:
            "Sebagian sumber tidak dapat diakses untuk percakapan ini. Jangan menebak isinya; jawab bagian yang sah atau minta klarifikasi.",
        };
        control.knowledgeResults.push(toolResult);
        return toolResult;
      }
      if (code !== "RETRIEVAL_EMPTY") {
        this.emitTool(input.sink, "knowledge_search", "failed");
      }
      const toolResult: KnowledgeToolResult =
        code === "RETRIEVAL_EMPTY"
          ? {
              status: "no_evidence",
              sections: [],
              unanswered: [],
              message: NO_EVIDENCE_TEXT,
            }
          : {
              status: "unavailable",
              sections: [],
              unanswered: [],
              message:
                "Layanan pencarian sumber resmi sedang tidak tersedia. Informasi tersebut belum dapat diverifikasi, dan tidak ada layanan atau transaksi yang dijalankan.",
            };
      control.knowledgeResults.push(toolResult);
      return toolResult;
    }
  }

  private async runSdk(input: {
    agent: Agent;
    servers: ReturnType<AgentMcpLoader["mcpServer"]>[];
    submitToolNames: Set<string>;
    writerInstructions: string;
    history: Array<{ role: "user" | "assistant"; content: string; attachmentIds: string[] }>;
    conversationId: string;
    currentText: string;
    writerText: string;
    currentAttachments: LoadedAttachment[];
    includeImages: boolean;
    signal: AbortSignal;
    sink: TurnSink;
    control: RunControl;
  }): Promise<SdkAnswer> {
    const history: AgentInputItem[] = [];
    for (const message of input.history) {
      if (message.role === "assistant") {
        history.push({
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: message.content }],
        });
      } else {
        history.push({
          type: "message",
          role: "user",
          content: message.content,
        });
      }
    }
    const current = this.modelInput({
      text: input.currentText,
      attachments: input.currentAttachments,
      includeImages: input.includeImages,
    });
    const submitToolNames = input.submitToolNames;
    try {
      await Promise.all(input.servers.map((server) => server.connect()));
      let currentInput = current;
      let attempts = 0;
      let phaseOutput = "";
      const toolOutputs: Array<{ name: string; output: string }> = [];
      for (;;) {
        try {
          const stream = await run(input.agent, [...history, currentInput], {
            stream: true,
            maxTurns: this.config.GOV_AGENT_MAX_TOOL_STEPS,
            signal: input.signal,
          });
          const callNames = new Map<string, string>();
          toolOutputs.length = 0;
          for await (const event of stream as AsyncIterable<RunStreamEvent>) {
            if (event.type === "run_item_stream_event") {
              const itemEvent = event as RunStreamEvent & {
                name?: string | undefined;
                item?: unknown;
              };
              const raw = rawItemOf(itemEvent.item);
              if (itemEvent.name === "tool_called" && raw) {
                const name = typeof raw["name"] === "string" ? raw["name"] : null;
                const callId =
                  typeof raw["callId"] === "string"
                    ? raw["callId"]
                    : typeof raw["id"] === "string"
                      ? raw["id"]
                      : null;
                if (name && callId) callNames.set(callId, name);
              } else if (itemEvent.name === "tool_output" && raw) {
                const callId = typeof raw["callId"] === "string" ? raw["callId"] : null;
                const name =
                  typeof raw["name"] === "string"
                    ? raw["name"]
                    : ((callId ? callNames.get(callId) : undefined) ?? "tool");
                toolOutputs.push({ name, output: toolOutputText(raw["output"]) });
              }
            }
            for (const mapped of mapSdkStreamEvent(event, { submitToolNames })) {
              if (mapped.type === "token") continue;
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
          phaseOutput = typeof stream.finalOutput === "string" ? stream.finalOutput : "";
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          const unknownTool =
            message.includes("not found in agent") || message.includes("Tool not found");
          if (!unknownTool || attempts >= 2) throw error;
          attempts += 1;

          input.sink.emit({
            version: 1,
            type: "tool_status",
            tool: "invalid_tool_call",
            status: "failed",
          });
          currentInput = this.modelInput({
            text: `${input.currentText}\n\n[Koreksi tool ${String(attempts)}: panggilan tool sebelumnya tidak valid karena nama tool tidak cocok persis dengan daftar aktif. Nama tool harus persis satu nama, misalnya knowledge_search, search_services, list_services, atau offer_service. Jangan menggabungkan atau mengulang nama tool. Lanjutkan jawaban atau panggil tool yang benar.]`,
            attachments: input.currentAttachments,
            includeImages: input.includeImages,
          });
        }
      }

      if (input.control.pendingPrompt) {
        return { text: phaseOutput, citations: [], streamed: false };
      }

      const writerCurrent = this.modelInput({
        text: input.writerText,
        attachments: input.currentAttachments,
        includeImages: input.includeImages,
      });
      const writerHistory: AgentInputItem[] = [...history, writerCurrent];
      if (toolOutputs.length > 0) {
        const summaries = toolOutputs
          .map(
            (entry, index) =>
              `[Hasil tool ${String(index + 1)}: ${entry.name}]\n${entry.output}\n[/Hasil tool ${String(index + 1)}]`,
          )
          .join("\n\n");
        writerHistory.push({
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: `Berikut hasil tool internal untuk disusun menjadi jawaban akhir warga. Jangan menampilkan nama tool, argumen, atau identifier internal. Gunakan hanya fakta relevan untuk pertanyaan warga.\n\n${summaries}`,
            },
          ],
        });
      }

      const writerAgent = new Agent({
        name: "gov-answer-writer",
        instructions: input.writerInstructions,
        model: govAgentModelInstance(),
        modelSettings: { temperature: 0 },
      });
      const knowledgeResults = input.control.knowledgeResults;
      const useKnowledge = knowledgeResults.length > 0 && !input.control.serviceFailure;
      const writerStream = await run(writerAgent, writerHistory, {
        stream: true,
        maxTurns: 1,
        signal: input.signal,
      });
      let rawText = "";
      let emittedText = "";
      let streamedCitations: Citation[] = [];
      const emitChunks = (value: string): void => {
        for (const chunk of splitPublicChunks(value)) {
          input.sink.emit({ version: 1, type: "token", delta: chunk });
          input.control.streamedChars += chunk.length;
          emittedText += chunk;
        }
      };
      const emitCitations = (values: Citation[]): void => {
        for (const citation of values) {
          input.sink.emit({ version: 1, type: "citation", citation });
        }
        streamedCitations = values;
      };

      if (useKnowledge) {
        const assembledResults: Array<ReturnType<typeof assembleKnowledgeAnswer>> = [];
        const tryAssemble = (): void => {
          if (assembledResults.length > 0 || !hasValidKnowledgeMarker(rawText, knowledgeResults)) {
            return;
          }
          const result = assembleKnowledgeAnswer(rawText, knowledgeResults);
          assembledResults.push(result);
          emitCitations(result.citations);
          emitChunks(result.text);
        };
        for await (const event of writerStream as AsyncIterable<RunStreamEvent>) {
          for (const mapped of mapSdkStreamEvent(event)) {
            if (mapped.type !== "token") continue;
            rawText += mapped.delta;
            tryAssemble();
          }
        }
        await writerStream.completed;
        if (!rawText && typeof writerStream.finalOutput === "string") {
          rawText = writerStream.finalOutput;
        }
        if (assembledResults.length === 0) {
          const result = assembleKnowledgeAnswer(rawText, knowledgeResults);
          assembledResults.push(result);
          emitCitations(result.citations);
          emitChunks(result.text);
        }
        const finalAssembled = assembledResults[0];
        if (!finalAssembled) throw new Error("ASSEMBLED_ANSWER_MISSING");
        return { text: finalAssembled.text, citations: streamedCitations, streamed: true };
      }

      const filter = new PublicTextFilter();
      for await (const event of writerStream as AsyncIterable<RunStreamEvent>) {
        for (const mapped of mapSdkStreamEvent(event)) {
          if (mapped.type !== "token") continue;
          rawText += mapped.delta;
          const safe = filter.push(mapped.delta);
          if (safe) emitChunks(safe);
        }
      }
      await writerStream.completed;
      if (!rawText && typeof writerStream.finalOutput === "string") {
        rawText = writerStream.finalOutput;
        const safe = filter.push(rawText);
        if (safe) emitChunks(safe);
      }
      const tail = filter.flush();
      if (tail) emitChunks(tail);
      return { text: emittedText, citations: [], streamed: true };
    } finally {
      await Promise.allSettled(input.servers.map((server) => server.close()));
    }
  }

  private async explainSelectedService(
    entry: SkillCatalogEntry,
    signal: AbortSignal,
  ): Promise<string> {
    try {
      const agent = new Agent({
        name: "gov-service-introduction",
        model: govAgentModelInstance(),
        instructions:
          "Jelaskan layanan dalam bahasa Indonesia yang ramah dan singkat. Sebutkan tujuan layanan, persyaratan utama yang tercantum, dan langkah pertama warga. Gunakan data layanan sebagai sumber fakta. Jangan mengklaim sudah membuka formulir, mendaftarkan permohonan, atau mengirim data. Hindari istilah internal dan jangan mengarang persyaratan.",
      });
      const result = await run(
        agent,
        JSON.stringify({
          layanan: entry.name,
          instansi: entry.institutionName,
          ringkasan: entry.description,
          panduan: entry.instructions,
        }),
        { maxTurns: 1, signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) },
      );
      if (typeof result.finalOutput === "string" && result.finalOutput.trim()) {
        return result.finalOutput.trim();
      }
    } catch {}
    return entry.description;
  }

  private serviceFailureFallback(
    failure: ServiceUnavailableResult,
    previousServiceName: string | null,
  ): string {
    const base = `Layanan **${failure.serviceName}** dari ${failure.institutionName} sedang tidak dapat dijangkau, jadi aktivasi belum berhasil dan formulir belum dapat dibuka.`;
    const previous = previousServiceName ? ` Layanan ${previousServiceName} tetap aktif.` : "";
    return `${base}${previous} Jika Anda ingin saya mencoba lagi, ketik “coba lagi”.`;
  }

  private async composeServiceFailureAnswer(input: {
    failure: ServiceUnavailableResult;
    previousServiceName: string | null;
    signal: AbortSignal;
  }): Promise<string> {
    const fallback = this.serviceFailureFallback(input.failure, input.previousServiceName);
    try {
      const agent = new Agent({
        name: "gov-service-unavailable",
        model: govAgentModelInstance(),
        instructions: [
          "Susun satu jawaban bahasa Indonesia yang ramah dan singkat kepada warga.",
          "Sebutkan nama layanan dan instansi yang terdampak.",
          "Jelaskan bahwa aktivasi layanan belum berhasil dan formulir belum dapat dibuka.",
          input.previousServiceName
            ? `Sebutkan bahwa layanan ${input.previousServiceName} tetap aktif dan tidak berubah.`
            : "",
          "Jika layanan dapat dicoba ulang, tawarkan warga mengetik “coba lagi” untuk mencoba lagi. Jangan menjanjikan waktu pemulihan dan jangan mengulang tool otomatis.",
          "Jangan sebutkan kode SERVICE_UNREACHABLE, reason, stage, nama koneksi, kredensial, ID layanan, UUID, atau penanda [[...]]. Jangan mengklaim formulir, draf, atau pengajuan sudah dibuat atau dikirim.",
          "Contoh: Layanan **Permohonan Informasi** dari PPID sedang tidak dapat dijangkau, jadi saya belum bisa membuka formulirnya. Jika Anda ingin saya mencoba lagi, ketik “coba lagi”.",
        ]
          .filter(Boolean)
          .join(" "),
      });
      const result = await run(
        agent,
        JSON.stringify({
          kegagalan: input.failure,
          layananSebelumnya: input.previousServiceName ?? null,
        }),
        {
          maxTurns: 1,
          signal: AbortSignal.any([input.signal, AbortSignal.timeout(8_000)]),
        },
      );
      const text = typeof result.finalOutput === "string" ? result.finalOutput.trim() : "";
      if (text.length > 0) return text;
    } catch {}
    return fallback;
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
    return payload["payload"] &&
      typeof payload["payload"] === "object" &&
      !Array.isArray(payload["payload"])
      ? recordOf(payload["payload"])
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
    const found = this.mcp.findTool(
      input.connections,
      input.operation.operation,
      input.operation.connection_id,
    );
    if (!found) return { valid: false, message: "Layanan instansi tidak tersedia." };
    const review = this.operationReview(input.operation);
    if (!review) return { valid: true, message: null };
    const tool = found.tool;
    if (review.draftShape === "flat") {
      return { valid: true, message: null };
    }
    const validationTool = tool.validationTool;
    if (!validationTool)
      return { valid: false, message: "Layanan validasi instansi tidak tersedia." };
    const attachments = await this.promptAttachments(input.operation);
    const validation = normalizeValidation(
      recordOf(
        await this.mcp.call(found.connection, validationTool, {
          payload: this.operationPayload(input.operation),
          documents: attachments.map((attachment) => ({
            field_key: attachment.fieldKey,
            filename: attachment.displayName,
            mime_type: attachment.detectedMime ?? "application/octet-stream",
            size_bytes: attachment.byteSize,
          })),
        }),
      ),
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
  }): Promise<{
    status: "submitted" | "unknown";
    ticketNumber?: string | undefined;
    text: string;
  }> {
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
        : this.mcp.findTool(input.connections, toolName)) ?? null;
    if (!create) {
      return {
        status: "unknown",
        text: "Layanan instansi tidak tersedia saat ini. Silakan coba lagi.",
      };
    }
    const review = this.operationReview(input.operation);
    const reconcileTool = create.tool.reconcileTool;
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
        const rawRecord = recordOf(raw);
        const structured = rawRecord["structuredContent"];
        return isRecord(structured) ? structured : rawRecord;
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
      retryable: false,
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

  private redactFormPayload(
    payload: Record<string, unknown>,
    form: FormState | null,
  ): Record<string, unknown> {
    if (!form) return payload;
    const secret = new Set(form.fields.filter((field) => field.secret).map((field) => field.path));
    const redact = (value: unknown, prefix = ""): unknown => {
      if (isArray(value)) return value.map((entry) => redact(entry, prefix));
      if (!value || typeof value !== "object") return value;
      const output: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(recordOf(value))) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (secret.has(path) || secret.has(key)) continue;
        output[key] = redact(entry, path);
      }
      return output;
    };
    const redacted = redact(payload);
    return isRecord(redacted) ? redacted : {};
  }

  private async relevantTicketsNote(conversationId: string): Promise<string> {
    const rows = await this.dataSource.query<
      Array<{
        service_name: string | null;
        operation: string;
        result: Record<string, unknown> | null;
      }>
    >(
      `select service_name, operation, result
         from public.agent_operations
        where conversation_id = $1
          and state = 'submitted'
          and result->>'ticketNumber' is not null
        order by updated_at desc
        limit 5`,
      [conversationId],
    );
    const tickets = rows.flatMap((row) => {
      const ticket = row.result?.["ticketNumber"];
      if (typeof ticket !== "string" || ticket.length === 0) return [];
      return [
        {
          service: row.service_name ?? row.operation,
          ticket,
        },
      ];
    });
    if (tickets.length === 0) return "";
    return `\n\n[Tiket resmi yang pernah tercatat dalam sesi ini, beserta layanan asalnya: ${JSON.stringify(
      tickets,
    )}. Gunakan hanya tiket yang relevan dengan pertanyaan warga. Jika warga menyebut tiket atau layanan lain, ikuti yang disebut. Jangan mengarang nomor tiket dan jangan menganggap tiket ini bukti transaksi lain.]`;
  }

  private draftNote(operation: AgentOperationRow | null, form: FormState | null): string {
    if (!operation) return "";
    if (["submitted", "cancelled", "failed", "unknown"].includes(operation.state)) return "";
    if (operation.expires_at && operation.expires_at.getTime() <= Date.now()) return "";
    const payload = form ? this.redactFormPayload(operation.payload, form) : operation.payload;
    return `\n\n[Draf layanan {${operation.service_name ?? operation.operation}} masih tersimpan di server. Operasi: ${
      operation.operation
    }. Payload: ${JSON.stringify(payload)}. Lampiran: ${JSON.stringify(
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
    let trace: TurnTrace | null = null;
    const sink: TurnSink = {
      emit: (event) => {
        if (trace) {
          if (event.type === "tool_status") {
            trace.tools.push({ name: event.tool, status: event.status });
          } else if (event.type === "error") {
            trace.rejections.push({ code: event.code });
          } else if (event.type === "state") {
            trace.stateChanges.push(event.state);
          }
        }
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
    const begin = begun.at(0);
    if (!begin) throw new Error("Missing begin");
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
    if (begin.kind === "existing" && begin.turn_id) {
      const existing = await this.dataSource.query<
        Array<{
          status: string;
          final_version: number | null;
          final_state: string | null;
          message_id: string | null;
        }>
      >(
        `select status::text as status, final_version, final_state, message_id
           from public.agent_turns
          where id = $1 and conversation_id = $2
          limit 1`,
        [begin.turn_id, input.conversationId],
      );
      const turn = existing.at(0);
      if (turn && turn.status !== "running") {
        sink.emit({
          version: 1,
          type: "session",
          conversationId: input.conversationId,
          snapshotVersion: turn.final_version ?? conversation.version,
        });
        sink.emit({
          version: 1,
          type: "done",
          messageId: turn.message_id,
          finalState: publicWorkflowStateSchema.parse(
            turn.final_state ?? conversation.public_state,
          ),
          snapshotVersion: turn.final_version ?? conversation.version,
        });
        await sink.flush();
        return;
      }

      sink.emit({ version: 1, type: "error", code: "VERSION_CONFLICT", retryable: true });
      await sink.flush();
      return;
    }
    const turnId = begin.turn_id;
    if (!turnId) throw new AppError(500, "TURN_NOT_STARTED");
    trace = {
      correlationId: input.correlationId,
      turnId,
      inputType: input.request.input.type,
      startedAt: Date.now(),
      tools: [],
      rejections: [],
      stateChanges: [],
    };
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
    let publicState: PublicWorkflowState;
    let assistantText = "";
    let assistantTextStreamed = false;
    let rawUuidCount = 0;
    let rawBracketUuidCount = 0;
    let citations: Citation[] = [];
    let failed = false;
    let failureCode: string | null = null;
    let userMessageText: string | null = null;
    let currentAttachmentIds: string[] = [];
    let serviceDecisionAudit: {
      offerId: string;
      accepted: boolean;
      outcome: string;
    } | null = null;
    const control = this.initialControl();
    const ticketNote = await this.relevantTicketsNote(input.conversationId).catch(() => "");

    try {
      ensureAgentsSdkBootstrap(this.config);
      const serviceState = await this.services.loadState(input.conversationId);
      let plan = await this.services.loadPlan(input.conversationId);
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
            expectedConnectionId: activeService.connectionId,
            expectedRevisionId: activeService.connectionId ? null : activeService.revisionId,
            expectedRevision: activeService.revision,
            expectedDigest: activeService.digest,
          })
        : null;
      if (!activeEntry) activeService = null;

      const revokedService = serviceState.active && !activeEntry ? serviceState.active : null;
      let accessNotice = "";
      if (revokedService) {
        gate = initialGateState();
        await this.services.end(input.conversationId, "revoked").catch(() => undefined);
        accessNotice = `[Layanan ${revokedService.name} dari ${revokedService.institution} baru saja ditutup karena publikasi atau izinnya tidak lagi berlaku. Tidak ada tool layanan lama yang dapat dijalankan. Jelaskan keadaan ini singkat dan bantu kebutuhan lain dengan katalog yang berlaku.]`;
      }
      let activeOperation = activeService
        ? await this.operations.active(input.conversationId, activeService.skillId)
        : await this.operations.active(input.conversationId);
      const spaces = await this.loadAllowedSpaces(conversation.institution_id);
      const allConnections = activeEntry
        ? await this.mcp.load(
            conversation.institution_id,
            activeEntry.connectionId ? [activeEntry.connectionId] : [],
          )
        : [];
      const connections = activeEntry
        ? restrictConnectionTools(allConnections, activeEntry.tools)
        : [];
      if (activeEntry && connections.length === 0) {
        accessNotice = `[Tool layanan ${activeEntry.name} sedang dinonaktifkan atau tidak lolos kontrak. Akses layanan lama ditutup lebih dahulu; jangan menjalankan tool layanan lama. Jelaskan keadaan ini singkat dan bantu kebutuhan lain dengan katalog yang berlaku.]`;
        await this.services.end(input.conversationId, "revoked").catch(() => undefined);
        activeService = null;
        activeEntry = null;
        activeOperation = null;
        gate = initialGateState();
        activationVersion += 1;
      }
      const catalog = activeEntry ? [activeEntry] : [];
      let reconciliationNote = "";
      if (activeOperation?.state === "unknown") {
        const owner = connections.find((connection) =>
          connection.tools.some((tool) => tool.name === activeOperation?.operation),
        );
        const tool = owner?.tools.find(
          (candidate) => candidate.name === activeOperation?.operation,
        );
        const reconcileTool = tool?.reconcileTool ?? null;
        if (owner && reconcileTool) {
          const outcome = await this.operations.reconcileUnknown({
            operation: activeOperation,
            connection: owner,
            reconcile: async (connection, key) =>
              recordOf(
                await this.mcp.call(connection, reconcileTool, {
                  idempotency_key: key,
                }),
              ),
          });
          if (outcome.status === "submitted") {
            const refreshed = await this.operations.byId(activeOperation.id);
            if (refreshed) activeOperation = refreshed;
            reconciliationNote = `\n\n[Hasil pengajuan yang sebelumnya belum pasti sudah ditemukan melalui rekonsiliasi: tiket ${outcome.ticketNumber ?? "-"}. Sampaikan bukti ini dan jangan mengirim ulang.]`;
          }
        }
      }
      if (activeOperation) control.operationId = activeOperation.id;
      const currentTurn = input.request.input;
      const formAssist = currentTurn.type === "form_assist" ? currentTurn : null;
      if (formAssist) {
        const live = await this.liveForm(input.conversationId, input.bindingHash);
        const field = live?.fields.find((candidate) => candidate.path === formAssist.fieldKey);
        const allowed =
          Boolean(live) &&
          live?.draftId === formAssist.draftId &&
          Boolean(field) &&
          (formAssist.action !== "read_document" ||
            Object.hasOwn(live.documents, formAssist.fieldKey));
        if (!allowed) throw new AppError(400, "INVALID_REQUEST");
      }
      const formContextNote =
        currentTurn.type === "message"
          ? [
              currentTurn.formFocus
                ? `[Fokus formulir: ${currentTurn.formFocus}. Gunakan hanya sebagai rujukan bagian; jangan mengubah kolom tanpa permintaan warga.]`
                : "",
              currentTurn.appContext
                ? `[Konteks aplikasi formulir dari warga: ${currentTurn.appContext}]`
                : "",
            ]
              .filter(Boolean)
              .join("\n")
          : "";
      if (currentTurn.type === "message") {
        userMessageText = currentTurn.text;
        currentAttachmentIds = currentTurn.attachmentIds;
      } else if (formAssist) {
        userMessageText = `${formAssist.action === "explain" ? "Jelaskan kolom" : "Bantu tulis"} ${formAssist.fieldKey}.`;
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
        const offeredSkillId =
          gate.pendingPrompt?.kind === "service_offer" ? gate.pendingPrompt.serviceId : null;
        let result: ServiceDecision | null = null;
        let activationFailure: ServiceUnavailableResult | null = null;
        let failureSkillId: string | null = null;

        if (currentTurn.accepted) {
          const offer = await this.services.loadOfferForDecision(
            input.conversationId,
            currentTurn.offerId,
          );
          const probeValid =
            offer !== null &&
            offer.state === "pending" &&
            offer.expiresAt.getTime() > Date.now() &&
            offer.activationVersion === activationVersion &&
            serviceState.activationVersion === activationVersion;
          if (offer && probeValid) {
            let probe:
              | { ok: true }
              | {
                  ok: false;
                  reason: string;
                  stage: string;
                  retryable: boolean;
                  technicalCode: string;
                };
            if (!offer.connectionId) {
              probe = {
                ok: false,
                reason: "publication_changed",
                stage: "connection",
                retryable: false,
                technicalCode: "CONNECTION_MISSING",
              };
            } else {
              const entry = await this.skills.loadEntry({
                agentId: agent.id,
                institutionId: conversation.institution_id,
                skillId: offer.skillId,
                expectedConnectionId: offer.connectionId,
                expectedRevisionId: null,
                expectedRevision: offer.skillRevision,
                expectedDigest: offer.digest,
              });
              probe = entry
                ? await this.mcp.probeService(entry)
                : {
                    ok: false,
                    reason: "publication_changed",
                    stage: "connection",
                    retryable: false,
                    technicalCode: "SERVICE_PUBLICATION_CHANGED",
                  };
            }
            if (!probe.ok) {
              const failure: ServiceUnavailableResult = {
                ok: false,
                code: "SERVICE_UNREACHABLE",
                serviceName: offer.serviceName,
                institutionName: offer.institution,
                stage: probe.stage,
                reason: probe.reason,
                retryable: probe.retryable,
              };
              this.logger.warn(
                JSON.stringify({
                  event: "service_probe_failed",
                  tool: "service_selection",
                  conversationId: input.conversationId,
                  turnId,
                  serviceName: offer.serviceName,
                  institutionName: offer.institution,
                  stage: probe.stage,
                  reason: probe.reason,
                  retryable: probe.retryable,
                  technicalCode: probe.technicalCode,
                }),
              );
              const closed = await this.services.markOfferUnavailable({
                conversationId: input.conversationId,
                offerId: currentTurn.offerId,
                activationVersion: offer.activationVersion,
              });
              result = closed;
              if (closed.outcome === "unavailable") {
                activationFailure = failure;
                failureSkillId = offer.skillId;
                control.serviceFailure = failure;
                control.serviceFailurePreviousName = previousName;
              }
            }
          }
        }
        if (!result) {
          result = await this.services.decide({
            conversationId: input.conversationId,
            offerId: currentTurn.offerId,
            accepted: currentTurn.accepted,
          });
        }
        serviceDecisionAudit = {
          offerId: currentTurn.offerId,
          accepted: currentTurn.accepted,
          outcome: result.outcome,
        };
        const planSkillId =
          offeredSkillId ??
          failureSkillId ??
          result.state.active?.skillId ??
          result.state.pendingOffer?.skillId ??
          null;
        if (planSkillId && plan.some((item) => item.skillId === planSkillId)) {
          const nextStatus: ServicePlanStatus =
            result.outcome === "accepted"
              ? "active"
              : result.outcome === "rejected"
                ? "planned"
                : result.outcome === "expired" || result.outcome === "unavailable"
                  ? "unavailable"
                  : "planned";
          await this.services.setPlanStatus({
            conversationId: input.conversationId,
            skillId: planSkillId,
            status: nextStatus,
          });
          plan = await this.services.loadPlan(input.conversationId);
        }
        gate = initialGateState();
        publicState = "active";
        control.operationId = null;
        if (result.outcome === "accepted" && result.state.active) {
          const previousSkillId = activeService?.skillId ?? null;
          activeService = result.state.active;
          if (
            previousSkillId &&
            previousSkillId !== activeService.skillId &&
            plan.some((item) => item.skillId === previousSkillId)
          ) {
            await this.services.setPlanStatus({
              conversationId: input.conversationId,
              skillId: previousSkillId,
              status: "completed",
            });
            await this.services.loadPlan(input.conversationId);
          }
          activeEntry = await this.skills.loadEntry({
            agentId: agent.id,
            institutionId: conversation.institution_id,
            skillId: activeService.skillId,
            expectedConnectionId: activeService.connectionId,
            expectedRevisionId: activeService.connectionId ? null : activeService.revisionId,
            expectedRevision: activeService.revision,
            expectedDigest: activeService.digest,
          });
          const draft = await this.operations.active(input.conversationId, activeService.skillId);
          assistantText = previousName
            ? `Layanan ${activeService.name} dari ${activeService.institution} aktif menggantikan ${previousName}.`
            : `Layanan ${activeService.name} dari ${activeService.institution} aktif.`;
          if (activeEntry) {
            assistantText += ` ${await this.explainSelectedService(activeEntry, input.signal)}`;
          } else {
            assistantText +=
              " Namun revisi layanan aktif tidak dapat dimuat saat ini; cari ulang layanan sebelum melanjutkan.";
          }
          if (draft && draft.state !== "submitted" && draft.state !== "cancelled") {
            assistantText += ` Draf ${activeService.name} yang masih berlaku dapat dilanjutkan.`;
          }
        } else if (result.outcome === "rejected") {
          assistantText = activeService
            ? `Tawaran ${offeredName ?? "layanan"} ditutup. Layanan ${activeService.name} tetap aktif.`
            : `Tawaran ${offeredName ?? "layanan"} ditutup.`;
        } else if (result.outcome === "expired") {
          assistantText = activeService
            ? `Tawaran ${offeredName ?? "layanan"} sudah kedaluwarsa. Layanan ${activeService.name} tetap aktif.`
            : `Tawaran ${offeredName ?? "layanan"} sudah kedaluwarsa. Silakan cari layanan kembali.`;
        } else if (result.outcome === "unavailable") {
          if (activationFailure) {
            assistantText = await this.composeServiceFailureAnswer({
              failure: activationFailure,
              previousServiceName: previousName,
              signal: input.signal,
            });
          } else {
            assistantText = activeService
              ? `Layanan ${offeredName ?? "yang ditawarkan"} sudah berubah atau tidak tersedia. Layanan ${activeService.name} tetap aktif.`
              : `Layanan ${offeredName ?? "yang ditawarkan"} sudah berubah atau tidak tersedia. Silakan cari layanan kembali.`;
          }
        } else {
          assistantText = activeService
            ? `Keputusan ini sudah tidak berlaku. Layanan ${activeService.name} tetap aktif.`
            : "Keputusan ini sudah tidak berlaku. Silakan cari layanan kembali.";
        }
        sink.emit({ version: 1, type: "state", state: publicState });
      } else if (currentTurn.type === "end_service") {
        const endedName = activeService?.name ?? null;
        const endedSkillId = activeService?.skillId ?? null;
        await this.services.end(input.conversationId);
        if (endedSkillId && plan.some((item) => item.skillId === endedSkillId)) {
          await this.services.setPlanStatus({
            conversationId: input.conversationId,
            skillId: endedSkillId,
            status: "completed",
          });
          await this.services.loadPlan(input.conversationId);
        }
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
      } else if (decision !== null && !gate.pendingPrompt) {
        publicState = "active";
        assistantText =
          "Kartu keputusan ini sudah tidak berlaku. Tidak ada data yang dikirim. Muat ulang percakapan dan gunakan kartu review terbaru jika masih tersedia.";
        sink.emit({ version: 1, type: "state", state: publicState });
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
            const claimed = await this.operations.confirm(activeOperation.id);
            const confirmed = await this.operations.byId(activeOperation.id);
            if (!confirmed) throw new AppError(409, "OPERATION_NOT_FOUND");
            control.operationId = confirmed.id;
            const existingTicket =
              typeof confirmed.result?.["ticketNumber"] === "string"
                ? confirmed.result["ticketNumber"]
                : null;
            const result = !claimed
              ? existingTicket
                ? {
                    status: "submitted" as const,
                    text: `Pengajuan sudah tercatat dengan nomor ${existingTicket}.`,
                    ticketNumber: existingTicket,
                    result: confirmed.result ?? {},
                  }
                : {
                    status: "unknown" as const,
                    text: "Konfirmasi ini sudah diproses di tab lain. Tidak ada pengiriman kedua.",
                    result: {},
                  }
              : await this.dispatchConfirmed({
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
              if (confirmed.skill_id && plan.some((item) => item.skillId === confirmed.skill_id)) {
                await this.services.setPlanStatus({
                  conversationId: input.conversationId,
                  skillId: confirmed.skill_id,
                  status: "active",
                  operationId: confirmed.id,
                  operationKind: "evidence",
                });
                await this.services.loadPlan(input.conversationId);
              }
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
            const claimed = await this.operations.confirm(activeOperation.id);
            const confirmed = await this.operations.byId(activeOperation.id);
            if (!confirmed) throw new AppError(409, "OPERATION_NOT_FOUND");
            control.operationId = confirmed.id;
            const existingTicket =
              typeof confirmed.result?.["ticketNumber"] === "string"
                ? confirmed.result["ticketNumber"]
                : null;
            const result = !claimed
              ? existingTicket
                ? {
                    status: "submitted" as const,
                    text: `Pengajuan sudah tercatat dengan nomor ${existingTicket}.`,
                    ticketNumber: existingTicket,
                    result: confirmed.result ?? {},
                  }
                : {
                    status: "unknown" as const,
                    text: "Konfirmasi ini sudah diproses di tab lain. Tidak ada pengiriman kedua.",
                    result: {},
                  }
              : await this.dispatchConfirmed({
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
              if (confirmed.skill_id && plan.some((item) => item.skillId === confirmed.skill_id)) {
                await this.services.setPlanStatus({
                  conversationId: input.conversationId,
                  skillId: confirmed.skill_id,
                  status: "active",
                  operationId: confirmed.id,
                  operationKind: "evidence",
                });
                await this.services.loadPlan(input.conversationId);
              }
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
      } else {
        if (currentTurn.type === "message") {
          userMessageText = currentTurn.text;
          currentAttachmentIds = currentTurn.attachmentIds;
        } else if (formAssist) {
          userMessageText = `${formAssist.action} ${formAssist.fieldKey}`;
        } else {
          userMessageText =
            currentTurn.type === "consent"
              ? `Consent ${currentTurn.accepted ? "accepted" : "declined"}.`
              : currentTurn.type === "review"
                ? `Review ${currentTurn.accepted ? "accepted" : "declined"}.`
                : currentTurn.type === "confirmation"
                  ? `Confirmation ${currentTurn.accepted ? "accepted" : "declined"}.`
                  : `Aksi ${currentTurn.type}.`;
        }
        const attachments =
          currentTurn.type === "message"
            ? await this.loadAttachments(input.conversationId, currentTurn.attachmentIds, true)
            : [];
        const liveForm = await this.liveForm(input.conversationId, input.bindingHash);
        const available = await this.loadAttachments(
          input.conversationId,
          (
            await this.dataSource.query<Array<{ id: string }>>(
              `select id from public.agent_attachments
                where conversation_id = $1 and state in ('ready', 'attached_to_form')
                  and upload_purpose = 'chat'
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
          bindingHash: input.bindingHash,
          agentId: agent.id,
          institutionId: conversation.institution_id,
          userMessage: userMessageText,
          activeService,
          activationVersion,
          plan,
          correlationId: input.correlationId,
          signal: input.signal,
          control,
          sink,
          gate,
          availableAttachments: available,
          turnId,
          form: liveForm,
        });
        const history = await this.loadHistory(input.conversationId);
        const pendingCard =
          gate.pendingPrompt?.kind === "review_consent" ||
          gate.pendingPrompt?.kind === "consent" ||
          gate.pendingPrompt?.kind === "review" ||
          gate.pendingPrompt?.kind === "confirmation"
            ? gate.pendingPrompt.kind
            : null;
        const gateNote = pendingCard
          ? `\n\n[Ada kartu ${pendingCard} yang masih sah. Jika warga hanya mengetik "ya", "ok", "setuju", atau sejenisnya tanpa data baru, jangan panggil tool persiapan; arahkan warga kembali ke tombol pada kartu yang sah. ${
              liveForm
                ? "Jika warga mengoreksi satu field, panggil edit_form_fields dengan fieldKey dan value baru"
                : "Jika warga mengoreksi satu field, panggil update_draft_field dengan fieldKey dan value baru"
            }; jangan panggil tool persiapan. Jika warga meminta layanan lain atau beralih layanan, panggil search_services lalu offer_service untuk layanan yang diminta; jangan menahan warga pada kartu review. Kartu lama akan ditolak setelah peralihan.]`
          : "";
        const pendingOfferNote =
          gate.pendingPrompt?.kind === "service_offer"
            ? `\n\n[Ada tawaran layanan ${gate.pendingPrompt.serviceName} yang menunggu keputusan tombol. Pesan chat tidak mengaktifkan layanan.]`
            : "";
        const serviceNote = activeEntry
          ? `${pendingOfferNote}${this.draftNote(activeOperation, liveForm)}${gateNote}`
          : pendingOfferNote;
        const sdkAnswer = await this.runSdk({
          agent: built.agent,
          servers: built.servers,
          submitToolNames: built.submitToolNames,
          writerInstructions: built.writerInstructions,
          history,
          conversationId: input.conversationId,
          currentText: `${userMessageText}${formContextNote}${
            formAssist ? this.formAssistInstruction(formAssist) : ""
          }${serviceNote}${accessNotice ? `\n\n${accessNotice}` : ""}${reconciliationNote}${ticketNote}`,
          writerText: userMessageText,
          currentAttachments: attachments,
          includeImages: activeService === null,
          signal: input.signal,
          sink,
          control,
        });
        assistantText = sdkAnswer.text;
        assistantTextStreamed = sdkAnswer.streamed;
        citations = sdkAnswer.citations;

        const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
        rawUuidCount = (assistantText.match(uuidPattern) ?? []).length;
        rawBracketUuidCount = (
          assistantText.match(
            /\[\[\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*\]\]/gi,
          ) ?? []
        ).length;
        publicState = control.publicState ?? "active";
        if (!control.pendingPrompt && gate.pendingPrompt) {
          publicState = publicStateForPrompt(gate.pendingPrompt);
        }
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
        } else if (control.serviceFailure) {
          citations = [];
          if (!assistantText.trim()) {
            assistantText = this.serviceFailureFallback(
              control.serviceFailure,
              control.serviceFailurePreviousName,
            );
            assistantTextStreamed = false;
          }
        } else if (control.knowledgeResults.length > 0) {
          if (!assistantTextStreamed) {
            const assembled = assembleKnowledgeAnswer(assistantText, control.knowledgeResults);
            assistantText = assembled.text;
            citations = assembled.citations;
          }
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
      if (
        control.serviceFailure &&
        !(error instanceof Error && (error.name === "AbortError" || input.signal.aborted))
      ) {
        this.logger.warn(
          `Turn ${turnId} model answer failed after service probe failure; using safe fallback.`,
        );
        failed = false;
        failureCode = null;
        publicState = control.publicState ?? "active";
        citations = [];
        assistantText = this.serviceFailureFallback(
          control.serviceFailure,
          control.serviceFailurePreviousName,
        );
      } else if (error instanceof MaxTurnsExceededError) {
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
            : error instanceof KnowledgeRetrievalError
              ? error.code === "SCOPE_VIOLATION"
                ? "SCOPE_VIOLATION"
                : "RETRIEVAL_UNAVAILABLE"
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

    if (
      !failed &&
      !control.pendingPrompt &&
      !assistantTextStreamed &&
      assistantText.trim().length > 0
    ) {
      for (const citation of citations) {
        sink.emit({ version: 1, type: "citation", citation });
      }
      for (const delta of splitPublicChunks(assistantText)) {
        sink.emit({ version: 1, type: "token", delta });
        control.streamedChars += delta.length;
      }
    }
    if (control.pendingPrompt) {
      assistantText = "";
    }
    const messages: Array<{
      id: string;
      role: "user" | "assistant";
      content: string;
      citations: Citation[];
      attachment_ids: string[];
      metadata: Record<string, unknown>;
    }> = [];
    if (userMessageText !== null && userMessageText.trim().length > 0) {
      messages.push({
        id: randomUUID(),
        role: "user",
        content: userMessageText,
        citations: [],
        attachment_ids: currentAttachmentIds,
        metadata: { source: "citizen" },
      });
    }
    if (assistantText.trim().length > 0) {
      messages.push({
        id: randomUUID(),
        role: "assistant",
        content: assistantText,
        citations,
        attachment_ids: [],
        metadata: { source: "assistant" },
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
            ...(serviceDecisionAudit ? { serviceDecision: serviceDecisionAudit } : {}),
          }),
          input.correlationId,
          failed ? "unknown" : "completed",
          publicState,
          assistantId,
          failureCode,
        ],
      );
      const version = committed.at(0)?.new_version ?? conversation.version + 1;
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
    this.logger.log(
      JSON.stringify({
        event: "agent_turn_trace",
        correlationId: trace.correlationId,
        turnId: trace.turnId,
        conversationId: input.conversationId,
        inputType: trace.inputType,
        tools: trace.tools,
        rejectionCodes: trace.rejections,
        stateChanges: [...new Set(trace.stateChanges)],
        knowledge: {
          calls: control.knowledgeCalls,
          statuses: control.knowledgeResults.map((result) => result.status),
          budget: {
            roundsRemaining: control.knowledgeBudget.roundsRemaining,
            callsRemaining: control.knowledgeBudget.callsRemaining,
            spacesUsed: control.knowledgeBudget.spaces.size,
          },
        },
        rawAnswerUuidCount: rawUuidCount,
        rawAnswerBracketUuidCount: rawBracketUuidCount,
        finalState: publicState,
        failed,
        failureCode,
        elapsedMs: Date.now() - trace.startedAt,
      }),
    );
    await sink.flush();
  }
}

function publicStateForPrompt(prompt: PromptDescriptor): PublicWorkflowState {
  switch (prompt.kind) {
    case "review_consent":
    case "consent":
      return "awaiting_consent";
    case "review":
      return "awaiting_review";
    case "confirmation":
    case "service_offer":
      return "awaiting_confirmation";
    case "handoff":
      return "handoff";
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

export function isAutomatedLegacyMessage(metadata: unknown): boolean {
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const record = recordOf(metadata);
  if (record["automated"] === true || record["synthetic"] === true) return true;
  const source = record["source"] ?? record["origin"];
  return (
    source === "service_selection" ||
    source === "service_selection_decision" ||
    source === "service_offer_decision"
  );
}
