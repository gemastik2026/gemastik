import { createHash, randomUUID } from "node:crypto";
import { InjectDataSource } from "@nestjs/typeorm";
import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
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
  fieldKey: "ktp" | "tor" | "dokumen_pendukung";
};

export type AgentOperationRow = {
  id: string;
  conversation_id: string;
  operation: string;
  review_version: number;
  payload: PpidDraft;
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

type CallResult = {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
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

@Injectable()
export class PpidOperationsService {
  private readonly attachmentKey: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    const config = configService.getOrThrow<AppConfig>("app");
    this.attachmentKey = Buffer.from(config.GOV_AGENT_ATTACHMENT_KEY, "base64");
  }

  async active(conversationId: string): Promise<AgentOperationRow | null> {
    const rows = await this.dataSource.query<AgentOperationRow[]>(
      `select id, conversation_id, operation, review_version, payload, attachments,
              state, validation, validation_fingerprint, review_checksum,
              consent_id, consent_accepted_at, confirmation_id, idempotency_key,
              dispatch_attempted_at, confirmed_at, result, safe_failure_code
         from public.agent_operations
        where conversation_id = $1
          and state not in ('submitted', 'cancelled', 'failed')
        order by created_at desc
        limit 1`,
      [conversationId],
    );
    return rows.at(0) ?? null;
  }

  async byId(operationId: string): Promise<AgentOperationRow | null> {
    const rows = await this.dataSource.query<AgentOperationRow[]>(
      `select id, conversation_id, operation, review_version, payload, attachments,
              state, validation, validation_fingerprint, review_checksum,
              consent_id, consent_accepted_at, confirmation_id, idempotency_key,
              dispatch_attempted_at, confirmed_at, result, safe_failure_code
         from public.agent_operations where id = $1`,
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
    payload: PpidDraft;
  }): Promise<{
    valid: boolean;
    missingFields: string[];
    issues: string[];
    raw: Record<string, unknown>;
  }> {
    const connection = input.connections.find((candidate) =>
      candidate.tools.some((tool) => tool.name === PPID_VALIDATE_OPERATION),
    );
    if (!connection) {
      return {
        valid: false,
        missingFields: [],
        issues: ["Layanan validasi PPID tidak tersedia."],
        raw: {},
      };
    }
    const result = resultPayload(
      await input.call(connection, PPID_VALIDATE_OPERATION, input.payload),
    );
    const envelope = result.success === true && result.data ? result.data : result;
    const data = envelope as {
      valid?: unknown;
      missing_fields?: unknown;
      issues?: unknown;
    };
    return {
      valid: data.valid === true,
      missingFields: Array.isArray(data.missing_fields)
        ? data.missing_fields.filter((value): value is string => typeof value === "string")
        : [],
      issues: Array.isArray(data.issues)
        ? data.issues.filter((value): value is string => typeof value === "string")
        : [],
      raw: result,
    };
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
    const existing = await this.active(input.conversationId);
    const fingerprint = checksum(
      `${canonicalPayload(input.payload)}:${JSON.stringify(
        input.attachments.map((item) => `${item.attachmentId}:${item.fieldKey}`).sort(),
      )}`,
    );
    if (existing) {
      const rows = await this.dataSource.query<AgentOperationRow[]>(
        `update public.agent_operations
            set turn_id = $2,
                review_version = case when $3 then review_version + 1 else greatest(review_version, 1) end,
                payload = $4::jsonb,
                attachments = $5::jsonb,
                state = $6,
                validation = $7::jsonb,
                validation_fingerprint = $8,
                review_checksum = $9,
                consent_id = case when $3 then gen_random_uuid() else coalesce(consent_id, gen_random_uuid()) end,
                consent_accepted_at = case when $3 then null else consent_accepted_at end,
                confirmation_id = null,
                updated_at = now()
          where id = $1
          returning id, conversation_id, operation, review_version, payload, attachments,
                    state, validation, validation_fingerprint, review_checksum,
                    consent_id, consent_accepted_at, confirmation_id, idempotency_key,
                    dispatch_attempted_at, confirmed_at, result, safe_failure_code`,
        [
          existing.id,
          input.turnId,
          !existing.consent_accepted_at || input.resetConsent,
          JSON.stringify(input.payload),
          JSON.stringify(input.attachments),
          input.valid ? input.state : "drafting",
          JSON.stringify(input.validation),
          fingerprint,
          fingerprint,
        ],
      );
      if (!rows[0]) throw new Error("AGENT_OPERATION_UPDATE_FAILED");
      return rows[0];
    }
    const rows = await this.dataSource.query<AgentOperationRow[]>(
      `insert into public.agent_operations (
         conversation_id, turn_id, operation, review_version, payload, attachments,
         state, validation, validation_fingerprint, review_checksum, idempotency_key, consent_id
       ) values (
         $1::uuid, $2::uuid, $3, 1, $4::jsonb, $5::jsonb, $6, $7::jsonb, $8, $8, $9::uuid, gen_random_uuid()
       )
       returning id, conversation_id, operation, review_version, payload, attachments,
                 state, validation, validation_fingerprint, review_checksum,
                 consent_id, consent_accepted_at, confirmation_id, idempotency_key,
                 dispatch_attempted_at, confirmed_at, result, safe_failure_code`,
      [
        input.conversationId,
        input.turnId,
        PPID_INFORMATION_OPERATION,
        JSON.stringify(input.payload),
        JSON.stringify(input.attachments),
        input.valid ? input.state : "drafting",
        JSON.stringify(input.validation),
        fingerprint,
        randomUUID(),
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

  async confirm(operationId: string): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = 'submitting',
              confirmation_id = coalesce(confirmation_id, gen_random_uuid()),
              confirmed_at = now(),
              updated_at = now()
        where id = $1`,
      [operationId],
    );
  }

  async cancel(operationId: string): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = 'cancelled', updated_at = now()
        where id = $1 and state not in ('submitted', 'cancelled')`,
      [operationId],
    );
  }

  private async attachmentDocument(input: {
    conversationId: string;
    attachmentId: string;
  }): Promise<{ data: string; sha256: string; filename: string; mime_type: string }> {
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        display_name: string;
        detected_mime: string | null;
        declared_mime: string;
        checksum: string;
        object_ref: string;
        object_iv: string;
        object_authentication_tag: string;
        expires_at: Date;
      }>
    >(
      `select id, display_name, detected_mime, declared_mime, checksum,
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
    };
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
  }): Promise<{
    status: "submitted" | "unknown";
    ticketNumber?: string;
    result: Record<string, unknown>;
  }> {
    const { operation } = input;
    if (operation.state === "submitted" && operation.result) {
      const ticket = operation.result.ticketNumber;
      return {
        status: "submitted",
        ...(typeof ticket === "string" ? { ticketNumber: ticket } : {}),
        result: operation.result,
      };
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

    const payload: Record<string, unknown> = {
      ...operation.payload,
      idempotency_key: operation.idempotency_key,
    };
    for (const attachment of operation.attachments) {
      payload[attachment.fieldKey] = await this.attachmentDocument({
        conversationId: operation.conversation_id,
        attachmentId: attachment.attachmentId,
      });
    }

    let response: Record<string, unknown> = {};
    let failure: unknown = null;
    try {
      response = resultPayload(
        await input.call(input.connection, PPID_INFORMATION_OPERATION, payload),
      );
    } catch (error) {
      failure = error;
    }

    const data =
      response.success === true && response.data && typeof response.data === "object"
        ? (response.data as Record<string, unknown>)
        : response;
    const ticket = typeof data.ticket_number === "string" ? data.ticket_number : null;
    if (ticket && (data.status === "submitted" || data.status === "duplicate")) {
      const result = {
        ticketNumber: ticket,
        status: data.status,
        ...(data.status === "duplicate" ? { duplicate: true } : {}),
      };
      await this.finish(operation.id, "submitted", result);
      return { status: "submitted", ticketNumber: ticket, result };
    }

    const reconciled = await input
      .reconcile(input.connection, operation.idempotency_key)
      .catch(() => ({}));
    const reconciledItem = reconciledTicketFrom(reconciled);
    if (reconciledItem) {
      const result = { ticketNumber: reconciledItem, status: "submitted", reconciled: true };
      await this.finish(operation.id, "submitted", result);
      return { status: "submitted", ticketNumber: reconciledItem, result };
    }

    await this.finish(operation.id, "unknown", {
      failure:
        failure instanceof Error
          ? failure.message
          : typeof response.error === "object"
            ? response.error
            : { connected: failure === null },
    });
    return { status: "unknown", result: {} };
  }

  private async finish(
    operationId: string,
    state: "submitted" | "unknown",
    result: Record<string, unknown>,
  ): Promise<void> {
    await this.dataSource.query(
      `update public.agent_operations
          set state = $2, result = $3::jsonb, updated_at = now()
        where id = $1`,
      [operationId, state, JSON.stringify(result)],
    );
  }
}

function reconciledTicket(value: Record<string, unknown>): string | null {
  const data =
    value.success === true && value.data && typeof value.data === "object"
      ? (value.data as Record<string, unknown>)
      : value;
  const items = Array.isArray(data.items) ? data.items : [];
  for (const item of items) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { ticket_number?: unknown }).ticket_number === "string"
    ) {
      return (item as { ticket_number: string }).ticket_number;
    }
  }
  return null;
}

export function reconciledTicketFrom(value: Record<string, unknown>): string | null {
  return reconciledTicket(value);
}
