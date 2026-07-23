import { PpidError } from "./errors.js";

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
}

export interface CreateInput extends InformationRequestDraft {
  idempotency_key: string;
}

export interface CreateOutput {
  status: "submitted" | "duplicate" | "unknown";
  ticket_number: string;
}

export type LookupInput =
  | { ticket_number: string; nik?: never }
  | { ticket_number?: never; nik: string };

export interface SafeStatus {
  ticket_number: string;
  rincian_informasi: string;
  status: string;
  created_at: string;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
}

export type LookupOutput = SafeStatus[];
export type ReconcileInput = { idempotency_key: string };
export type ReconcileOutput = SafeStatus[];

export class PpidClient {
  #baseUrl: string;
  #token: string;
  #maxBodyBytes = 65536;

  constructor(config: { baseUrl: string; token: string }) {
    this.#baseUrl = config.baseUrl.replace(/\/$/, "");
    this.#token = config.token;
  }

  #headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.#token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...extra,
    };
  }

  async #fetch(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    const response = await fetch(`${this.#baseUrl}${path}`, { ...init, signal });

    const contentLength = response.headers.get("content-length");
    if (contentLength && Number(contentLength) > this.#maxBodyBytes) {
      throw new PpidError("UPSTREAM_CONTRACT_INVALID", "Response too large", false);
    }

    const text = await response.text();
    if (text.length > this.#maxBodyBytes) {
      throw new PpidError("UPSTREAM_CONTRACT_INVALID", "Response too large", false);
    }

    return {
      ...response,
      json: async () => JSON.parse(text) as unknown,
      text: async () => text,
    } as Response;
  }

  async validate(input: InformationRequestDraft, signal: AbortSignal): Promise<ValidateOutput> {
    const res = await this.#fetch("/api/integration/v1/information-requests/validate", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    if (!res.ok) throw new PpidError("INVALID_INPUT", `Validation failed: ${res.status}`, false);

    return res.json() as Promise<ValidateOutput>;
  }

  async create(input: CreateInput, signal: AbortSignal): Promise<CreateOutput> {
    const { idempotency_key, ...draft } = input;

    try {
      const res = await this.#fetch("/api/integration/v1/information-requests", {
        method: "POST",
        headers: this.#headers({ "Idempotency-Key": idempotency_key }),
        body: JSON.stringify(draft),
      }, signal);

      if (res.status === 409) throw new PpidError("IDEMPOTENCY_CONFLICT", "Idempotency conflict", false);
      if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
      if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
      if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);

      return res.json() as Promise<CreateOutput>;
    } catch (err) {
      if (err instanceof PpidError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new PpidError("MUTATION_RESULT_UNKNOWN", "Mutation timeout — result unknown", false);
      }
      throw new PpidError("TEMPORARY_FAILURE", String(err), true);
    }
  }

  async lookup(input: LookupInput, signal: AbortSignal): Promise<LookupOutput> {
    const res = await this.#fetch("/api/integration/v1/information-requests/lookup", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 404) throw new PpidError("NOT_FOUND", "Not found", false);
    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);

    return res.json() as Promise<LookupOutput>;
  }

  async reconcile(input: ReconcileInput, signal: AbortSignal): Promise<ReconcileOutput> {
    const res = await this.#fetch("/api/integration/v1/information-requests/reconcile", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 404) throw new PpidError("NOT_FOUND", "Not found", false);
    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);

    return res.json() as Promise<ReconcileOutput>;
  }

  async ready(signal: AbortSignal): Promise<boolean> {
    try {
      const res = await fetch(`${this.#baseUrl}/api/health`, { signal });
      return res.ok;
    } catch {
      return false;
    }
  }
}
