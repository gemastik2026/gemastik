import { createHash, randomUUID } from "node:crypto";
import { InjectDataSource } from "@nestjs/typeorm";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource, type EntityManager } from "typeorm";
import type { AppConfig } from "../../config/configuration";
import { StorageService } from "../../storage/storage.service";
import { decryptAttachmentObject } from "../../attachments/crypto";
import type { AgentMcpConnection } from "./agent-mcp";

export const PPID_INFORMATION_OPERATION = "ppid.create_information_request";
export const PPID_VALIDATE_OPERATION = "ppid.validate_information_request";
export const PPID_RECONCILE_OPERATION = "ppid.reconcile_information_request";

export type PpidDraft = {
  nama_lengkap: string;
  nik: string;
  alamat: string;
  pekerjaan: string;
  no_telpon: string;
  email: string;
  rincian_informasi: string;
  tujuan_penggunaan: string;
  cara_memperoleh: "melihat_membaca" | "mendengarkan" | "salinan";
  cara_mendapatkan_salinan: "ambil_langsung" | "email" | "pos" | "kurir";
};

export type PpidOperationAttachment = {
  attachmentId: string;
  fieldKey: string;

  checksum?: string | null | undefined;
  displayName?: string | null | undefined;
  detectedMime?: string | null | undefined;
  byteSize?: number | null | undefined;
};

export type AgentOperationRow = {
  id: string;
  conversation_id: string;
  operation: string;
  review_version: number;
  payload: Record<string, unknown>;
  attachments: PpidOperationAttachment[];
  state: string;
  validation: Record<string, unknown> | null;
  validation_fingerprint: string | null;
  review_checksum: string | null;
  consent_id: string | null;
  consent_accepted_at: Date | null;
  confirmation_id: string | null;
  idempotency_key: string;
  dispatch_attempted_at: Date | null;
  confirmed_at: Date | null;
  result: Record<string, unknown> | null;
  safe_failure_code: string | null;
  connection_id?: string | null | undefined;
  operation_class?: "draft" | "transaction" | undefined;
  review_metadata?: Record<string, unknown> | null | undefined;
  request_state?: Record<string, unknown> | null | undefined;
  expires_at?: Date | null | undefined;
  institution_name?: string | null | undefined;
  service_name?: string | null | undefined;
  skill_id?: string | null | undefined;
  skill_revision_id?: string | null | undefined;
  activation_version?: number | undefined;
};

export const PPID_FIELD_LABELS: Record<keyof PpidDraft, string> = {
  nama_lengkap: "Nama lengkap",
  nik: "NIK",
  alamat: "Alamat",
  pekerjaan: "Pekerjaan",
  no_telpon: "Nomor telepon",
  email: "Email",
  rincian_informasi: "Rincian informasi",
  tujuan_penggunaan: "Tujuan penggunaan",
  cara_memperoleh: "Cara memperoleh",
  cara_mendapatkan_salinan: "Cara mendapatkan salinan",
};

export function canonicalPayload(payload: PpidDraft): string {
  const ordered = Object.fromEntries(
    (Object.keys(PPID_FIELD_LABELS) as Array<keyof PpidDraft>).map((key) => [key, payload[key]]),
  );
  return JSON.stringify(ordered);
}

export function checksum(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

type CallResult = {
  content?: Array<{ type?: string | undefined; text?: string | undefined }> | undefined;
  structuredContent?: unknown | undefined;
  isError?: boolean | undefined;
};

function resultPayload(value: unknown): Record<string, unknown> {
  const result = value as CallResult;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as Record<string, unknown>;
  }
  const text = Array.isArray(result.content)
    ? result.content
        .flatMap((entry) => (typeof entry.text === "string" ? [entry.text] : []))
        .join("")
    : "";
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function responseData(value: Record<string, unknown>): Record<string, unknown> {
  return value["success"] === true && value["data"] && typeof value["data"] === "object"
    ? (value["data"] as Record<string, unknown>)
    : value;
}

function extractMcpEnvelope(value: Record<string, unknown>): Record<string, unknown> {
  const result = value as CallResult & Record<string, unknown>;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as Record<string, unknown>;
  }
  if (Array.isArray(result.content)) {
    const text = result.content
      .flatMap((entry) => (typeof entry.text === "string" ? [entry.text] : []))
      .join("");
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {}
    }
  }
  return value;
}

export function normalizeValidation(value: Record<string, unknown>): {
  valid: boolean;
  missingFields: string[];
  missingDocuments: string[];
  issues: string[];
  raw: Record<string, unknown>;
} {
  const envelope = extractMcpEnvelope(value);
  const data = responseData(envelope);
  const stringArray = (candidate: unknown): string[] =>
    Array.isArray(candidate)
      ? candidate.filter((entry): entry is string => typeof entry === "string")
      : [];
  const missingFields = [
    ...stringArray(data["missing_fields"]),
    ...stringArray(data["missingFields"]),
  ];
  const issues = stringArray(data["issues"]);
  const error = envelope["error"];
  if (issues.length === 0 && error && typeof error === "object") {
    const message = (error as { message?: unknown | undefined }).message;
    if (typeof message === "string" && message.length > 0) issues.push(message);
  }
  return {
    valid: data["valid"] === true,
    missingFields,
    missingDocuments: [
      ...stringArray(data["missing_documents"]),
      ...stringArray(data["missingDocuments"]),
    ],
    issues,
    raw: value,
  };
}

export type DraftShape = "flat" | "payload_documents";

function operationSelect(): string {
  return `id, conversation_id, operation, review_version, payload, attachments,
          state, validation, validation_fingerprint, review_checksum,
          consent_id, consent_accepted_at, confirmation_id, idempotency_key,
          dispatch_attempted_at, confirmed_at, result, safe_failure_code,
          connection_id, operation_class, review_metadata, request_state,
          expires_at, institution_name, service_name,
          skill_id, skill_revision_id, activation_version`;
}

@Injectable()
export class AgentOperationsService {
  private readonly attachmentKey: Buffer;

  constructor(
    @InjectDataSource() protected readonly dataSource: DataSource,
    protected readonly storage: StorageService,
    configService: ConfigService,
  ) {
    const config = configService.getOrThrow<AppConfig>("app");
    this.attachmentKey = Buffer.from(config.GOV_AGENT_ATTACHMENT_KEY, "base64");
  }

  async active(
    conversationId: string,
    skillId?: string | null,
    db: DataSource | EntityManager = this.dataSource,
  ): Promise<AgentOperationRow | null> {
    const rows = await db.query<AgentOperationRow[]>(
      `select ${operationSelect()}
         from public.agent_operations
        where conversation_id = $1
          and ($2::uuid is null or skill_id = $2)
          and state not in ('submitted', 'cancelled', 'failed')
        order by created_at desc
        limit 1`,
      [conversationId, skillId ?? null],
    );
    return rows.at(0) ?? null;
  }

  async byId(operationId: string): Promise<AgentOperationRow | null> {
    const rows = await this.dataSource.query<AgentOperationRow[]>(
      `select ${operationSelect()} from public.agent_operations where id = $1`,
      [operationId],
    );
    return rows.at(0) ?? null;
  }

  async validate(input: {
    connections: AgentMcpConnection[];
    call: (
      connection: AgentMcpConnection,
      name: string,
      args: Record<string, unknown>,
    ) => Promise<unknown>;
    payload: Record<string, unknown>;
    toolName?: string | undefined;
    attachmentMode?: "omit" | "metadata" | undefined;
    attachments?: PpidOperationAttachment[] | undefined;
  }): Promise<ReturnType<typeof normalizeValidation>> {
    const toolName = input.toolName ?? PPID_VALIDATE_OPERATION;
    const connection = input.connections.find((candidate) =>
      candidate.tools.some((tool) => tool.name === toolName),
    );
    if (!connection) {
      return {
        valid: false,
        missingFields: [],
        missingDocuments: [],
        issues: ["Layanan validasi instansi tidak tersedia."],
        raw: {},
      };
    }
    const args =
      input.attachmentMode === "metadata"
        ? {
            ...requiredValue(input.payload),
            documents: (input.attachments ?? []).map((attachment) => ({
              field_key: attachment.fieldKey,
              filename: "lampiran",
              mime_type: "application/octet-stream",
              size_bytes: 1,
            })),
          }
        : input.payload;
    return normalizeValidation(
      (await input.call(connection, toolName, args)) as Record<string, unknown>,
    );
  }

  async upsertDraft(input: {
    conversationId: string;
    turnId: string;
    payload: PpidDraft;
    attachments: PpidOperationAttachment[];
    validation: Record<string, unknown>;
    valid: boolean;
    state: "awaiting_consent" | "awaiting_review";
    resetConsent: boolean;
  }): Promise<AgentOperationRow> {
    return this.saveDraft({
      conversationId: input.conversationId,
      turnId: input.turnId,
      operation: PPID_INFORMATION_OPERATION,
      payload: input.payload,
      attachments: input.attachments,
      validation: input.validation,
      valid: input.valid,
      state: input.state,
      resetConsent: input.resetConsent,
    });
  }

  async saveDraft(
    input: {
      conversationId: string;
      turnId: string;
      operation: string;
      payload: Record<string, unknown>;
      attachments: PpidOperationAttachment[];
      validation: Record<string, unknown>;
      valid: boolean;
      state: "awaiting_consent" | "awaiting_review" | "drafting";
      resetConsent: boolean;
      connectionId?: string | null | undefined;
      operationClass?: "draft" | "transaction" | undefined;
      reviewMetadata?: Record<string, unknown> | null | undefined;
      requestState?: Record<string, unknown> | null | undefined;
      expiresAt?: Date | null | undefined;
      institutionName?: string | null | undefined;
      serviceName?: string | null | undefined;
      skillId?: string | null | undefined;
      skillRevisionId?: string | null | undefined;
      activationVersion?: number | undefined;
    },
    db: DataSource | EntityManager = this.dataSource,
  ): Promise<AgentOperationRow> {
    const existing = await this.active(input.conversationId, input.skillId ?? null, db);
    const fingerprint = checksum(
      `${stableStringify(input.payload)}:${stableStringify(
        input.attachments
          .map((item) => `${item.attachmentId}:${item.fieldKey}:${item.checksum ?? ""}`)
          .sort(),
      )}`,
    );
    const expiresAt =
      input.expiresAt ??
      (input.reviewMetadata && typeof input.reviewMetadata["expiresInSeconds"] === "number"
        ? new Date(Date.now() + input.reviewMetadata["expiresInSeconds"] * 1_000)
        : new Date(Date.now() + 30 * 60 * 1_000));
    const params = [
      input.operation,
      JSON.stringify(input.payload),
      JSON.stringify(input.attachments),
      input.valid ? input.state : "drafting",
      JSON.stringify(input.validation),
      fingerprint,
      expiresAt,
      input.connectionId ?? null,
      input.operationClass ?? "transaction",
      input.reviewMetadata ? JSON.stringify(input.reviewMetadata) : null,
      input.requestState ? JSON.stringify(input.requestState) : null,
      input.institutionName ?? null,
      input.serviceName ?? null,
      input.skillId ?? null,
      input.skillRevisionId ?? null,
      input.activationVersion ?? 0,
    ];
    if (existing) {
      const result = await db.query<[AgentOperationRow[] | undefined, number]>(
        `update public.agent_operations
            set turn_id = $2,
                review_version = case when $3 then review_version + 1 else greatest(review_version, 1) end,
                operation = $4,
                payload = $5::jsonb,
                attachments = $6::jsonb,
                state = $7,
                validation = $8::jsonb,
                validation_fingerprint = $9,
                review_checksum = $9,
                consent_id = case when $3 then gen_random_uuid() else coalesce(consent_id, gen_random_uuid()) end,
                consent_accepted_at = case when $3 then null else consent_accepted_at end,
                confirmation_id = null,
                expires_at = $10,
                connection_id = $11,
                operation_class = $12,
                review_metadata = $13::jsonb,
                request_state = $14::jsonb,
                institution_name = $15,
                service_name = $16,
                skill_id = $17,
                skill_revision_id = $18,
                activation_version = $19,
                updated_at = now()
          where id = $1 and state not in ('submitting', 'submitted', 'unknown', 'cancelled')
          returning ${operationSelect()}`,
        [existing.id, input.turnId, !existing.consent_accepted_at || input.resetConsent, ...params],
      );
      const updated = result[0]?.[0];
      if (!updated) throw new Error("AGENT_OPERATION_UPDATE_FAILED");
      return updated;
    }
    const rows = await db.query<AgentOperationRow[]>(
      `insert into public.agent_operations (
         conversation_id, turn_id, operation, review_version, payload, attachments,
         state, validation, validation_fingerprint, review_checksum, idempotency_key,
         consent_id, expires_at, connection_id, operation_class, review_metadata,
         request_state, institution_name, service_name,
         skill_id, skill_revision_id, activation_version
       ) values (
         $1::uuid, $2::uuid, $3, 1, $4::jsonb, $5::jsonb, $6, $7::jsonb, $8, $8,
         $9::uuid, gen_random_uuid(), $10, $11, $12, $13::jsonb, $14::jsonb, $15, $16,
         $17, $18, $19
       )
       returning ${operationSelect()}`,
      [
        input.conversationId,
        input.turnId,
        input.operation,
        JSON.stringify(input.payload),
        JSON.stringify(input.attachments),
        input.valid ? input.state : "drafting",
        JSON.stringify(input.validation),
        fingerprint,
        randomUUID(),
        expiresAt,
        input.connectionId ?? null,
        input.operationClass ?? "transaction",
        input.reviewMetadata ? JSON.stringify(input.reviewMetadata) : null,
        input.requestState ? JSON.stringify(input.requestState) : null,
        input.institutionName ?? null,
        input.serviceName ?? null,
        input.skillId ?? null,
        input.skillRevisionId ?? null,
        input.activationVersion ?? 0,
      ],
    );
    if (!rows[0]) throw new Error("AGENT_OPERATION_CREATE_FAILED");
    return rows[0];
  }

  async consent(operationId: string, accepted: boolean, state: string): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = $2,
              consent_id = coalesce(consent_id, gen_random_uuid()),
              consent_accepted_at = case when $3 then now() else consent_accepted_at end,
              updated_at = now()
        where id = $1`,
      [operationId, state, accepted],
    );
  }

  async confirm(operationId: string): Promise<boolean> {
    const result = await this.dataSource.query<[Array<{ id: string }> | undefined, number]>(
      `update public.agent_operations
          set state = 'submitting',
              confirmation_id = coalesce(confirmation_id, gen_random_uuid()),
              confirmed_at = now(),
              updated_at = now()
        where id = $1
          and state not in ('submitting', 'submitted', 'unknown', 'cancelled')
        returning id`,
      [operationId],
    );
    return result[1] > 0;
  }

  async cancel(operationId: string): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = 'cancelled', updated_at = now()
        where id = $1 and state not in ('submitted', 'cancelled')`,
      [operationId],
    );
  }

  async closeReview(operationId: string): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = 'drafting', updated_at = now()
        where id = $1 and state not in ('submitted', 'cancelled', 'submitting', 'unknown')`,
      [operationId],
    );
  }

  private async attachmentDocument(input: {
    conversationId: string;
    attachmentId: string;
  }): Promise<{
    data: string;
    sha256: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
  }> {
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        display_name: string;
        detected_mime: string | null;
        declared_mime: string;
        byte_size: string | number;
        checksum: string;
        object_ref: string;
        object_iv: string;
        object_authentication_tag: string;
        expires_at: Date;
      }>
    >(
      `select id, display_name, detected_mime, declared_mime, byte_size, checksum,
              object_ref, object_iv, object_authentication_tag, expires_at
         from public.agent_attachments
        where id = $1 and conversation_id = $2`,
      [input.attachmentId, input.conversationId],
    );
    const row = rows.at(0);
    if (!row || row.expires_at.getTime() <= Date.now()) {
      throw new Error("PPID_ATTACHMENT_UNAVAILABLE");
    }
    const ciphertext = await this.storage.getObjectBytes(
      this.storage.buckets.attachments,
      row.object_ref,
    );
    const bytes = decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(ciphertext),
        iv: Buffer.from(row.object_iv, "hex"),
        authenticationTag: Buffer.from(row.object_authentication_tag, "hex"),
      },
      this.attachmentKey,
      {
        conversationId: input.conversationId,
        attachmentId: row.id,
        purpose: "original",
      },
    );
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== row.checksum) throw new Error("PPID_ATTACHMENT_INTEGRITY_FAILED");
    return {
      data: Buffer.from(bytes).toString("base64"),
      sha256: digest,
      filename: row.display_name,
      mime_type: row.detected_mime ?? row.declared_mime,
      size_bytes: Number(row.byte_size),
    };
  }

  buildDispatchArguments(
    operation: AgentOperationRow,
    shape: DraftShape,
    documents: Array<{
      fieldKey: string;
      data: string;
      sha256: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
    }>,
  ): Record<string, unknown> {
    if (shape === "payload_documents") {
      const payload =
        operation.payload["payload"] &&
        typeof operation.payload["payload"] === "object" &&
        !Array.isArray(operation.payload["payload"])
          ? (operation.payload["payload"] as Record<string, unknown>)
          : operation.payload;
      return {
        payload,
        documents: documents.map((document) => ({
          field_key: document.fieldKey,
          filename: document.filename,
          mime_type: document.mime_type,
          size_bytes: document.size_bytes,
          data: document.data,
          sha256: document.sha256,
        })),
        idempotency_key: operation.idempotency_key,
      };
    }
    const payload: Record<string, unknown> = {
      ...requiredValue(operation.payload),
      idempotency_key: operation.idempotency_key,
    };
    for (const document of documents) {
      payload[document.fieldKey] = {
        data: document.data,
        sha256: document.sha256,
        filename: document.filename,
        mime_type: document.mime_type,
      };
    }
    return payload;
  }

  async dispatch(input: {
    operation: AgentOperationRow;
    connection: AgentMcpConnection;
    call: (
      connection: AgentMcpConnection,
      name: string,
      args: Record<string, unknown>,
    ) => Promise<unknown>;
    reconcile: (connection: AgentMcpConnection, key: string) => Promise<Record<string, unknown>>;
    toolName?: string | undefined;
    draftShape?: DraftShape | undefined;
  }): Promise<{
    status: "submitted" | "unknown";
    ticketNumber?: string | undefined;
    result: Record<string, unknown>;
  }> {
    const { operation } = input;
    const toolName = input.toolName ?? operation.operation;
    const draftShape = input.draftShape ?? "flat";
    if (operation.state === "submitted" && operation.result) {
      const ticket = operation.result["ticketNumber"];
      return {
        status: "submitted",
        ...(typeof ticket === "string" ? { ticketNumber: ticket } : {}),
        result: operation.result,
      };
    }
    if (operation.expires_at && operation.expires_at.getTime() <= Date.now()) {
      return { status: "unknown", result: { failure: "OPERATION_EXPIRED" } };
    }
    if (
      operation.state === "submitting" &&
      operation.dispatch_attempted_at &&
      Date.now() - operation.dispatch_attempted_at.getTime() > 2_000
    ) {
      const reconciled = await input.reconcile(input.connection, operation.idempotency_key);
      const ticket = reconciledTicket(reconciled);
      if (ticket) {
        const result = { ticketNumber: ticket, status: "submitted", reconciled: true };
        await this.finish(operation.id, "submitted", result);
        return { status: "submitted", ticketNumber: ticket, result };
      }
    }

    await this.dataSource.query(
      `update public.agent_operations
          set dispatch_attempted_at = coalesce(dispatch_attempted_at, now()), updated_at = now()
        where id = $1`,
      [operation.id],
    );

    const documents: Array<{
      fieldKey: string;
      data: string;
      sha256: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
    }> = [];
    for (const attachment of operation.attachments) {
      const document = await this.attachmentDocument({
        conversationId: operation.conversation_id,
        attachmentId: attachment.attachmentId,
      });
      if (attachment.checksum && document.sha256 !== attachment.checksum) {
        await this.finish(operation.id, "failed", { failure: "ATTACHMENT_CHANGED" });
        return { status: "unknown", result: { failure: "ATTACHMENT_CHANGED" } };
      }
      documents.push({ fieldKey: attachment.fieldKey, ...document });
    }
    const payload = this.buildDispatchArguments(operation, draftShape, documents);

    let response: Record<string, unknown> = {};
    let failure: unknown = null;
    try {
      response = resultPayload(await input.call(input.connection, toolName, payload));
    } catch (error) {
      failure = error;
    }

    const data = responseData(response);
    const ticket =
      typeof data["ticket_number"] === "string"
        ? data["ticket_number"]
        : typeof data["ticketNumber"] === "string"
          ? data["ticketNumber"]
          : null;
    if (ticket && (data["status"] === "submitted" || data["status"] === "duplicate")) {
      const result = {
        ticketNumber: ticket,
        status: data["status"],
        ...(data["status"] === "duplicate" ? { duplicate: true } : {}),
      };
      await this.finish(operation.id, "submitted", result);
      return { status: "submitted", ticketNumber: ticket, result };
    }

    let reconciledItem: string | null = null;
    for (let attempt = 0; attempt < 4 && !reconciledItem; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 300));
      const reconciled = await input
        .reconcile(input.connection, operation.idempotency_key)
        .catch(() => ({}));
      reconciledItem = reconciledTicketFrom(reconciled);
    }
    if (reconciledItem) {
      const result = { ticketNumber: reconciledItem, status: "submitted", reconciled: true };
      await this.finish(operation.id, "submitted", result);
      return { status: "submitted", ticketNumber: reconciledItem, result };
    }

    await this.finish(operation.id, "unknown", {
      failure:
        failure instanceof Error
          ? failure.message
          : typeof response["error"] === "object"
            ? response["error"]
            : { connected: failure === null },
    });
    return { status: "unknown", result: {} };
  }

  async reconcileUnknown(input: {
    operation: AgentOperationRow;
    connection: AgentMcpConnection;
    reconcile: (connection: AgentMcpConnection, key: string) => Promise<Record<string, unknown>>;
  }): Promise<{
    status: "submitted" | "unknown";
    ticketNumber?: string | undefined;
    result: Record<string, unknown>;
  }> {
    const reconciled = await input
      .reconcile(input.connection, input.operation.idempotency_key)
      .catch(() => ({}));
    const ticket = reconciledTicketFrom(reconciled);
    if (ticket) {
      const result = { ticketNumber: ticket, status: "submitted", reconciled: true };
      await this.finish(input.operation.id, "submitted", result);
      return { status: "submitted", ticketNumber: ticket, result };
    }
    return { status: "unknown", result: {} };
  }

  private async finish(
    operationId: string,
    state: "submitted" | "unknown" | "failed",
    result: Record<string, unknown>,
  ): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = $2, result = $3::jsonb, updated_at = now()
        where id = $1
          and ($2 = 'submitted' or state <> 'submitted')`,
      [operationId, state, JSON.stringify(result)],
    );
  }
}

@Injectable()
export class PpidOperationsService extends AgentOperationsService {}

function reconciledTicket(value: Record<string, unknown>): string | null {
  const data = responseData(extractMcpEnvelope(value));
  const items = Array.isArray(data["items"]) ? data["items"] : [];
  for (const item of items) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { ticket_number?: unknown | undefined }).ticket_number === "string"
    ) {
      return (item as { ticket_number: string }).ticket_number;
    }
  }
  return null;
}

export function reconciledTicketFrom(value: Record<string, unknown>): string | null {
  return reconciledTicket(value);
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
