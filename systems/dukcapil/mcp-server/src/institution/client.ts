import { z } from "zod";
import { InstitutionMcpError } from "./errors.js";
import type {
  InstitutionClient,
  InstitutionDraft,
  InstitutionStatusPage,
  InstitutionStatusInput,
  InstitutionSubmission,
  InstitutionValidation,
} from "./server.js";

const MAX_BODY_BYTES = 24 * 1024 * 1024;
type RequestOptions = {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  idempotencyKey?: string | undefined;
  signal: AbortSignal;
  mutation?: boolean | undefined;
};

const submissionSchema = z.object({
  status: z.enum(["submitted", "duplicate", "unknown"]),
  ticket_number: z.string(),
});
const validationSchema = z.object({
  valid: z.boolean(),
  missing_fields: z.array(z.string()),
  missing_documents: z.array(z.string()),
  issues: z.array(z.string()),
});
const statusSchema = z
  .object({
    ticket_number: z.string(),
    service_code: z.string(),
    status: z.string(),
    applicant: z.string().optional(),
    submitted_at: z.string().optional(),
    updated_at: z.string().optional(),
    events: z.array(z.unknown()).optional(),
  })
  .loose();
const statusPageSchema = z.object({
  items: z.array(statusSchema),
  page: z.number(),
  page_size: z.number(),
  total_items: z.number(),
  total_pages: z.number(),
});
const reconcileSchema = z.object({
  found: z.boolean(),
  status: z.string(),
  ticket_number: z.string().nullable(),
});
const healthSchema = z.object({ status: z.string() });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface InstitutionClientConfig {
  baseUrl: string;
  token: string;
  requestTimeoutMs?: number | undefined;
}

export class InstitutionApiClient implements InstitutionClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #requestTimeoutMs: number;

  constructor(config: InstitutionClientConfig) {
    this.#baseUrl = config.baseUrl.replace(/\/$/, "");
    this.#token = config.token;
    this.#requestTimeoutMs = config.requestTimeoutMs ?? 30_000;
  }

  #headers(extra?: Record<string, string>) {
    return {
      "X-Integration-Token": this.#token,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...requiredValue(extra),
    };
  }

  async #request<T>(
    parse: (value: unknown) => T,
    { method, path, body, idempotencyKey, signal, mutation = false }: RequestOptions,
  ): Promise<T> {
    const bodyText = body === undefined ? undefined : JSON.stringify(body);
    if (bodyText && Buffer.byteLength(bodyText) > MAX_BODY_BYTES) {
      throw new InstitutionMcpError("INVALID_INPUT", "Request input is invalid", false);
    }
    const timeoutSignal = AbortSignal.timeout(this.#requestTimeoutMs);
    const combined = AbortSignal.any([signal, timeoutSignal]);
    try {
      const response = await fetch(`${this.#baseUrl}${path}`, {
        method,
        headers: this.#headers(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined),
        ...(bodyText ? { body: bodyText } : {}),
        signal: combined,
      });
      const text = await response.text();
      if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
        throw new InstitutionMcpError(
          "UPSTREAM_CONTRACT_INVALID",
          "Layanan instansi mengembalikan respons tidak valid",
          false,
        );
      }
      let data: unknown;
      try {
        data = text ? JSON.parse(text) : undefined;
      } catch {
        throw new InstitutionMcpError(
          "UPSTREAM_CONTRACT_INVALID",
          "Layanan instansi mengembalikan respons tidak valid",
          false,
        );
      }
      if (!response.ok) throw this.#mapHttpError(response.status, data);
      return parse(data);
    } catch (error) {
      if (error instanceof InstitutionMcpError) throw error;
      if (
        error instanceof DOMException &&
        (error.name === "AbortError" || error.name === "TimeoutError")
      ) {
        if (mutation) {
          throw new InstitutionMcpError(
            "MUTATION_RESULT_UNKNOWN",
            "Hasil pengajuan belum dapat dipastikan; periksa status sebelum mencoba lagi",
            true,
          );
        }
        throw new InstitutionMcpError(
          "TEMPORARY_FAILURE",
          "Layanan instansi sedang tidak tersedia",
          true,
        );
      }
      throw new InstitutionMcpError(
        "TEMPORARY_FAILURE",
        "Layanan instansi sedang tidak tersedia",
        true,
      );
    }
  }

  #mapHttpError(status: number, data: unknown) {
    const detail = isRecord(data) ? data["detail"] : undefined;
    if (status === 401) {
      return new InstitutionMcpError(
        "AUTHENTICATION_FAILED",
        "Kredensial integrasi instansi ditolak",
        false,
      );
    }
    if (status === 404) {
      return new InstitutionMcpError("NOT_FOUND", "Pengajuan atau layanan tidak ditemukan", false);
    }
    if (status === 409) {
      return new InstitutionMcpError(
        "IDEMPOTENCY_CONFLICT",
        "Kunci idempotensi bertentangan dengan pengajuan lain",
        false,
      );
    }
    if (status === 422 || status === 400) {
      return new InstitutionMcpError(
        "INVALID_INPUT",
        "Data pengajuan belum memenuhi persyaratan",
        false,
        detail,
      );
    }
    if (status === 429) {
      return new InstitutionMcpError(
        "RATE_LIMITED",
        "Batas permintaan layanan instansi tercapai",
        true,
      );
    }
    return new InstitutionMcpError(
      "TEMPORARY_FAILURE",
      "Layanan instansi sedang tidak tersedia",
      true,
    );
  }

  ready(signal: AbortSignal) {
    return this.#request((value) => healthSchema.parse(value).status === "ok", {
      method: "GET",
      path: "/api/health",
      signal,
    });
  }

  listServices(signal: AbortSignal) {
    return this.#request((value) => z.array(z.unknown()).parse(value), {
      method: "GET",
      path: "/integration/v1/services",
      signal,
    });
  }

  getRequirements(serviceCode: string, signal: AbortSignal) {
    return this.#request((value) => z.unknown().parse(value), {
      method: "GET",
      path: `/integration/v1/services/${encodeURIComponent(serviceCode)}/requirements`,
      signal,
    });
  }

  validate(serviceCode: string, draft: InstitutionDraft, signal: AbortSignal) {
    return this.#request((value): InstitutionValidation => validationSchema.parse(value), {
      method: "POST",
      path: `/integration/v1/${encodeURIComponent(serviceCode)}/validate`,
      body: draft,
      signal,
    });
  }

  submit(
    serviceCode: string,
    draft: InstitutionDraft,
    idempotencyKey: string,
    signal: AbortSignal,
  ) {
    return this.#request((value): InstitutionSubmission => submissionSchema.parse(value), {
      method: "POST",
      path: `/integration/v1/${encodeURIComponent(serviceCode)}`,
      body: draft,
      idempotencyKey,
      signal,
      mutation: true,
    });
  }

  status(input: InstitutionStatusInput, signal: AbortSignal) {
    return this.#request((value): InstitutionStatusPage => statusPageSchema.parse(value), {
      method: "POST",
      path: "/integration/v1/status",
      body: input,
      signal,
    });
  }

  reconcile(serviceCode: string, idempotencyKey: string, signal: AbortSignal) {
    return this.#request(
      (value): { found: boolean; status: string; ticket_number: string | null } =>
        reconcileSchema.parse(value),
      {
        method: "POST",
        path: `/integration/v1/${encodeURIComponent(serviceCode)}/reconcile`,
        body: { idempotency_key: idempotencyKey },
        signal,
      },
    );
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
