import { createHash } from "node:crypto";
import { z } from "zod";
import { PpidError, SAFE_ERROR_MESSAGES } from "./errors.js";
import type { PpidContractValidators } from "./contracts.js";

export interface InformationRequestDraft {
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
}

export interface ValidateOutput {
  valid: boolean;
  missing_fields: string[];
  issues?: string[] | undefined;
}

export interface CreateInput extends InformationRequestDraft {
  idempotency_key: string;
}

export interface DocumentAttachment {
  data: string;
  sha256: string;
  filename: string;
  mime_type: string;
}

export interface CreateWithDocumentsInput extends CreateInput {
  ktp: DocumentAttachment;
  tor?: DocumentAttachment | undefined;
}

export interface ObjectionDraft {
  nomor_permohonan: string;
  nama_lengkap: string;
  email: string;
  alamat: string;
  no_telpon: string;
  jenis_keberatan:
    | "Penolakan atas permintaan informasi berdasarkan alasan pengecualian"
    | "Tidak disediakannya informasi berkala"
    | "Tidak ditanggapinya permintaan informasi"
    | "Permintaan informasi ditanggapi tidak sebagaimana yang diminta"
    | "Tidak dipenuhinya permintaan informasi"
    | "Pengenaan biaya yang tidak wajar"
    | "Penyampaian informasi yang melebihi waktu yang diatur";
  alasan_keberatan: string;
  kasus_posisi: string;
}

export interface CreateObjectionInput extends ObjectionDraft {
  idempotency_key: string;
}

export interface CreateObjectionWithDocumentsInput extends CreateObjectionInput {
  ktp?: DocumentAttachment | undefined;
  dokumen_pendukung?: DocumentAttachment | undefined;
}

export interface CreateOutput {
  status: "submitted" | "duplicate" | "unknown";
  ticket_number: string;
}

export type LookupInput =
  | {
      ticket_number: string;
      nik?: never;
      page?: never;
      page_size?: never;
    }
  | {
      ticket_number?: never;
      nik: string;
      page?: number | undefined;
      page_size?: number | undefined;
    };

export interface SafeStatus {
  record_type: "information_request" | "objection";
  ticket_number: string;
  parent_ticket_number: string | null;
  rincian_informasi: string;
  objection_type: string | null;
  objection_reason: string | null;
  status: string;
  created_at: string;
  first_responded_at: string | null;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
}

export interface LookupOutput {
  items: SafeStatus[];
  server_now: string;
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
}
export type ReconcileInput = { idempotency_key: string };
export type ReconcileOutput = SafeStatus[];

const safeStatusSchema: z.ZodType<SafeStatus> = z.object({
  record_type: z.enum(["information_request", "objection"]),
  ticket_number: z.string(),
  parent_ticket_number: z.string().nullable(),
  rincian_informasi: z.string(),
  objection_type: z.string().nullable(),
  objection_reason: z.string().nullable(),
  status: z.string(),
  created_at: z.string(),
  first_responded_at: z.string().nullable(),
  processed_at: z.string().nullable(),
  admin_response: z.string().nullable(),
  rejection_reason: z.string().nullable(),
});

const validateOutputSchema: z.ZodType<ValidateOutput> = z.object({
  valid: z.boolean(),
  missing_fields: z.array(z.string()),
  issues: z.array(z.string()).optional(),
});

const createOutputSchema: z.ZodType<CreateOutput> = z.object({
  status: z.enum(["submitted", "duplicate", "unknown"]),
  ticket_number: z.string(),
});

const lookupOutputSchema: z.ZodType<LookupOutput> = z.object({
  items: z.array(safeStatusSchema),
  server_now: z.string(),
  page: z.number(),
  page_size: z.number(),
  total_items: z.number(),
  total_pages: z.number(),
});

const reconcileOutputSchema = z.union([z.array(safeStatusSchema), safeStatusSchema]);

const OPERATIONS = {
  validate: ["validateInformationRequest", "/integration/v1/information-requests/validate", false],
  validateObjection: ["validateObjection", "/integration/v1/objections/validate", false],
  create: ["createInformationRequest", "/integration/v1/information-requests", true],
  createObjection: ["createObjection", "/integration/v1/objections", true],
  lookup: ["lookupInformationRequestStatus", "/integration/v1/information-requests/lookup", false],
  reconcile: [
    "reconcileInformationRequest",
    "/integration/v1/information-requests/reconcile",
    false,
  ],
} as const;

type OperationKey = keyof typeof OPERATIONS;
type OperationTuple = readonly [string, string, boolean];

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 65_536;

type OperationConfig = {
  operationId: string;
  path: string;
  isMutation: boolean;
};

function getOperation(name: OperationKey): OperationConfig {
  const [operationId, path, isMutation] = OPERATIONS[name] as OperationTuple;
  return { operationId, path, isMutation };
}

function decodeDocumentAttachment(attachment: DocumentAttachment, maximum: number): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.data) || attachment.data.length % 4 !== 0) {
    throw new PpidError("INVALID_INPUT", "Invalid base64 document", false);
  }
  const bytes = new Uint8Array(Buffer.from(attachment.data, "base64"));
  if (bytes.byteLength === 0 || bytes.byteLength > maximum) {
    throw new PpidError("INVALID_INPUT", "Document size is invalid", false);
  }
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== attachment.sha256) {
    throw new PpidError("INVALID_INPUT", "SHA-256 mismatch", false);
  }
  return bytes;
}

export class PpidClient {
  #baseUrl: string;
  #token: string;
  #contracts: PpidContractValidators | null;
  #requestTimeoutMs: number;

  constructor(config: {
    baseUrl: string;
    token: string;
    contracts?: PpidContractValidators | undefined;
    requestTimeoutMs?: number | undefined;
  }) {
    this.#baseUrl = config.baseUrl.replace(/\/$/, "");
    this.#token = config.token;
    this.#contracts = config.contracts ?? null;
    this.#requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  #headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.#token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...requiredValue(extra),
    };
  }

  async #request(
    operation: OperationKey,
    body: unknown,
    callerSignal: AbortSignal,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const { operationId, path: urlPath, isMutation } = getOperation(operation);

    if (this.#contracts) {
      this.#contracts.assertIntegrationRequest(operationId, body);
    }

    const bodyStr = JSON.stringify(body);
    if (Buffer.byteLength(bodyStr) > MAX_BODY_BYTES) {
      throw new PpidError("INVALID_INPUT", SAFE_ERROR_MESSAGES.INVALID_INPUT, false);
    }

    const timeoutSignal = AbortSignal.timeout(this.#requestTimeoutMs);
    const combinedSignal = AbortSignal.any([callerSignal, timeoutSignal]);

    const parseJson = (text: string): unknown => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new PpidError(
          "UPSTREAM_CONTRACT_INVALID",
          SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
          false,
        );
      }
    };

    const attempt = async (): Promise<{ status: number; data: unknown }> => {
      const extraHeaders: Record<string, string> = {};
      if (idempotencyKey) {
        extraHeaders["Idempotency-Key"] = idempotencyKey;
      }

      const response = await fetch(`${this.#baseUrl}${urlPath}`, {
        method: "POST",
        headers: this.#headers(extraHeaders),
        body: bodyStr,
        signal: combinedSignal,
      });

      const cl = response.headers.get("content-length");
      if (cl && Number(cl) > MAX_BODY_BYTES) {
        throw new PpidError(
          "UPSTREAM_CONTRACT_INVALID",
          SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
          false,
        );
      }

      const text = await response.text();
      if (text.length > MAX_BODY_BYTES) {
        throw new PpidError(
          "UPSTREAM_CONTRACT_INVALID",
          SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
          false,
        );
      }

      const data = text.length > 0 ? parseJson(text) : undefined;
      return { status: response.status, data };
    };

    const maxAttempts = isMutation ? 1 : 2;
    let lastResult: { status: number; data: unknown } | null = null;

    for (let attemptNum = 1; attemptNum <= maxAttempts; attemptNum++) {
      try {
        lastResult = await attempt();
      } catch (err) {
        if (err instanceof PpidError) throw err;
        if (err instanceof DOMException && err.name === "AbortError") {
          if (isMutation) {
            throw new PpidError(
              "MUTATION_RESULT_UNKNOWN",
              SAFE_ERROR_MESSAGES.MUTATION_RESULT_UNKNOWN,
              false,
            );
          }
          if (attemptNum < maxAttempts) continue;
          throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
        }
        if (!isMutation && attemptNum < maxAttempts) continue;
        throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
      }

      if (!isMutation && attemptNum < maxAttempts && lastResult.status >= 500) {
        continue;
      }
      break;
    }

    if (!lastResult) {
      throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
    }

    const { status, data } = lastResult;

    if (operationId === "reconcileInformationRequest" && status === 404) {
      return [];
    }

    if (operationId === "reconcileInformationRequest" && status === 409) {
      throw new PpidError(
        "RECONCILIATION_INCONSISTENT",
        SAFE_ERROR_MESSAGES.RECONCILIATION_INCONSISTENT,
        false,
      );
    }

    if (status === 401) {
      throw new PpidError(
        "AUTHENTICATION_FAILED",
        SAFE_ERROR_MESSAGES.AUTHENTICATION_FAILED,
        false,
      );
    }
    if (status === 409) {
      throw new PpidError("IDEMPOTENCY_CONFLICT", SAFE_ERROR_MESSAGES.IDEMPOTENCY_CONFLICT, false);
    }
    if (status === 429) {
      throw new PpidError("RATE_LIMITED", SAFE_ERROR_MESSAGES.RATE_LIMITED, true);
    }
    if (status === 404) {
      throw new PpidError("NOT_FOUND", SAFE_ERROR_MESSAGES.NOT_FOUND, false);
    }
    if (status >= 500) {
      throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
    }
    if (![200, 201].includes(status)) {
      throw new PpidError("INVALID_INPUT", SAFE_ERROR_MESSAGES.INVALID_INPUT, false);
    }

    if (this.#contracts && data !== undefined) {
      this.#contracts.assertIntegrationResponse(operationId, data);
    }

    return data;
  }

  async #requestMultipart(
    operation: "create" | "createObjection",
    draft: object,
    attachments: Array<{
      field: string;
      attachment: DocumentAttachment;
      maximum: number;
    }>,
    callerSignal: AbortSignal,
    idempotencyKey: string,
  ): Promise<CreateOutput> {
    const { operationId, path: urlPath } = getOperation(operation);
    this.#contracts?.assertIntegrationRequest(operationId, draft);

    const form = new FormData();
    form.set("draft", JSON.stringify(draft));
    for (const { field, attachment, maximum } of attachments) {
      const bytes = decodeDocumentAttachment(attachment, maximum);
      form.set(
        field,
        new File([Uint8Array.from(bytes).buffer], attachment.filename, {
          type: attachment.mime_type,
        }),
      );
    }

    const timeoutSignal = AbortSignal.timeout(this.#requestTimeoutMs);
    const combinedSignal = AbortSignal.any([callerSignal, timeoutSignal]);
    let response: Response;
    try {
      response = await fetch(`${this.#baseUrl}${urlPath}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.#token}`,
          Accept: "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: form,
        signal: combinedSignal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new PpidError(
          "MUTATION_RESULT_UNKNOWN",
          SAFE_ERROR_MESSAGES.MUTATION_RESULT_UNKNOWN,
          false,
        );
      }
      throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
    }

    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_BODY_BYTES) {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        false,
      );
    }
    const text = await response.text();
    if (text.length > MAX_BODY_BYTES) {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        false,
      );
    }

    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        false,
      );
    }

    if (response.status === 401) {
      throw new PpidError(
        "AUTHENTICATION_FAILED",
        SAFE_ERROR_MESSAGES.AUTHENTICATION_FAILED,
        false,
      );
    }
    if (response.status === 404) {
      throw new PpidError("NOT_FOUND", SAFE_ERROR_MESSAGES.NOT_FOUND, false);
    }
    if (response.status === 409) {
      throw new PpidError("IDEMPOTENCY_CONFLICT", SAFE_ERROR_MESSAGES.IDEMPOTENCY_CONFLICT, false);
    }
    if (response.status === 429) {
      throw new PpidError("RATE_LIMITED", SAFE_ERROR_MESSAGES.RATE_LIMITED, true);
    }
    if (response.status >= 500) {
      throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
    }
    if (![200, 201].includes(response.status)) {
      throw new PpidError("INVALID_INPUT", SAFE_ERROR_MESSAGES.INVALID_INPUT, false);
    }

    this.#contracts?.assertIntegrationResponse(operationId, data);
    return createOutputSchema.parse(data);
  }

  async validate(input: InformationRequestDraft, signal: AbortSignal): Promise<ValidateOutput> {
    return validateOutputSchema.parse(await this.#request("validate", input, signal));
  }

  async validateObjection(input: ObjectionDraft, signal: AbortSignal): Promise<ValidateOutput> {
    return validateOutputSchema.parse(await this.#request("validateObjection", input, signal));
  }

  async create(input: CreateInput, signal: AbortSignal): Promise<CreateOutput> {
    const { idempotency_key, ...draft } = input;
    return createOutputSchema.parse(await this.#request("create", draft, signal, idempotency_key));
  }

  async createWithDocuments(
    input: CreateWithDocumentsInput,
    signal: AbortSignal,
  ): Promise<CreateOutput> {
    const { idempotency_key, ktp, tor, ...draft } = input;
    this.#contracts?.assertIntegrationRequest("createInformationRequest", draft);

    const decode = (attachment: DocumentAttachment, maximum: number): Uint8Array => {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(attachment.data) || attachment.data.length % 4 !== 0) {
        throw new PpidError("INVALID_INPUT", "Invalid base64 document", false);
      }
      const bytes = new Uint8Array(Buffer.from(attachment.data, "base64"));
      if (bytes.byteLength === 0 || bytes.byteLength > maximum) {
        throw new PpidError("INVALID_INPUT", "Document size is invalid", false);
      }
      const checksum = createHash("sha256").update(bytes).digest("hex");
      if (checksum !== attachment.sha256) {
        throw new PpidError("INVALID_INPUT", "SHA-256 mismatch", false);
      }
      return bytes;
    };

    const ktpBytes = decode(ktp, 5 * 1024 * 1024);
    const torBytes = tor ? decode(tor, 10 * 1024 * 1024) : null;
    const form = new FormData();
    form.set("draft", JSON.stringify(draft));
    form.set(
      "ktp",
      new File([Uint8Array.from(ktpBytes).buffer], ktp.filename, { type: ktp.mime_type }),
    );
    if (tor && torBytes) {
      form.set(
        "tor",
        new File([Uint8Array.from(torBytes).buffer], tor.filename, { type: tor.mime_type }),
      );
    }

    const timeoutSignal = AbortSignal.timeout(this.#requestTimeoutMs);
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);
    let response: Response;
    try {
      response = await fetch(`${this.#baseUrl}${getOperation("create").path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.#token}`,
          Accept: "application/json",
          "Idempotency-Key": idempotency_key,
        },
        body: form,
        signal: combinedSignal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new PpidError(
          "MUTATION_RESULT_UNKNOWN",
          SAFE_ERROR_MESSAGES.MUTATION_RESULT_UNKNOWN,
          false,
        );
      }
      throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
    }

    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_BODY_BYTES) {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        false,
      );
    }
    const text = await response.text();
    if (text.length > MAX_BODY_BYTES) {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        false,
      );
    }
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      throw new PpidError(
        "UPSTREAM_CONTRACT_INVALID",
        SAFE_ERROR_MESSAGES.UPSTREAM_CONTRACT_INVALID,
        false,
      );
    }

    if (response.status === 401) {
      throw new PpidError(
        "AUTHENTICATION_FAILED",
        SAFE_ERROR_MESSAGES.AUTHENTICATION_FAILED,
        false,
      );
    }
    if (response.status === 409) {
      throw new PpidError("IDEMPOTENCY_CONFLICT", SAFE_ERROR_MESSAGES.IDEMPOTENCY_CONFLICT, false);
    }
    if (response.status === 429) {
      throw new PpidError("RATE_LIMITED", SAFE_ERROR_MESSAGES.RATE_LIMITED, true);
    }
    if (response.status >= 500) {
      throw new PpidError("TEMPORARY_FAILURE", SAFE_ERROR_MESSAGES.TEMPORARY_FAILURE, true);
    }
    if (![200, 201].includes(response.status)) {
      throw new PpidError("INVALID_INPUT", SAFE_ERROR_MESSAGES.INVALID_INPUT, false);
    }

    this.#contracts?.assertIntegrationResponse("createInformationRequest", data);
    return createOutputSchema.parse(data);
  }

  async createObjection(input: CreateObjectionInput, signal: AbortSignal): Promise<CreateOutput> {
    const { idempotency_key, ...draft } = input;
    return createOutputSchema.parse(
      await this.#request("createObjection", draft, signal, idempotency_key),
    );
  }

  async createObjectionWithDocuments(
    input: CreateObjectionWithDocumentsInput,
    signal: AbortSignal,
  ): Promise<CreateOutput> {
    const { idempotency_key, ktp, dokumen_pendukung, ...draft } = input;
    const attachments = [
      ...(ktp ? [{ field: "ktp", attachment: ktp, maximum: 5 * 1024 * 1024 }] : []),
      ...(dokumen_pendukung
        ? [{ field: "dokumen_pendukung", attachment: dokumen_pendukung, maximum: 10 * 1024 * 1024 }]
        : []),
    ];
    if (attachments.length === 0) {
      throw new PpidError("INVALID_INPUT", SAFE_ERROR_MESSAGES.INVALID_INPUT, false);
    }
    return this.#requestMultipart("createObjection", draft, attachments, signal, idempotency_key);
  }

  async lookup(input: LookupInput, signal: AbortSignal): Promise<LookupOutput> {
    return lookupOutputSchema.parse(await this.#request("lookup", input, signal));
  }

  async reconcile(input: ReconcileInput, signal: AbortSignal): Promise<ReconcileOutput> {
    const result = reconcileOutputSchema.parse(await this.#request("reconcile", input, signal));
    return Array.isArray(result) ? result : [result];
  }

  async ready(signal: AbortSignal): Promise<boolean> {
    try {
      const res = await fetch(`${this.#baseUrl}/api/health`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
