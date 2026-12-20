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
  body?: unknown | undefined;
  idempotencyKey?: string | undefined;
  signal: AbortSignal;
  mutation?: boolean | undefined;
};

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

  async #request<T>({
    method,
    path,
    body,
    idempotencyKey,
    signal,
    mutation = false,
  }: RequestOptions): Promise<T> {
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
      return data as T;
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
    const detail =
      data && typeof data === "object" && "detail" in data
        ? (data as { detail?: unknown | undefined }).detail
        : undefined;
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
    return this.#request<{ status: string }>({ method: "GET", path: "/api/health", signal }).then(
      (data) => data.status === "ok",
    );
  }

  listServices(signal: AbortSignal) {
    return this.#request<unknown[]>({ method: "GET", path: "/integration/v1/services", signal });
  }

  getRequirements(serviceCode: string, signal: AbortSignal) {
    return this.#request<unknown>({
      method: "GET",
      path: `/integration/v1/services/${encodeURIComponent(serviceCode)}/requirements`,
      signal,
    });
  }

  validate(serviceCode: string, draft: InstitutionDraft, signal: AbortSignal) {
    return this.#request<InstitutionValidation>({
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
    return this.#request<InstitutionSubmission>({
      method: "POST",
      path: `/integration/v1/${encodeURIComponent(serviceCode)}`,
      body: draft,
      idempotencyKey,
      signal,
      mutation: true,
    });
  }

  status(input: InstitutionStatusInput, signal: AbortSignal) {
    return this.#request<InstitutionStatusPage>({
      method: "POST",
      path: "/integration/v1/status",
      body: input,
      signal,
    });
  }

  reconcile(serviceCode: string, idempotencyKey: string, signal: AbortSignal) {
    return this.#request<{ found: boolean; status: string; ticket_number: string | null }>({
      method: "POST",
      path: `/integration/v1/${encodeURIComponent(serviceCode)}/reconcile`,
      body: { idempotency_key: idempotencyKey },
      signal,
    });
  }
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
