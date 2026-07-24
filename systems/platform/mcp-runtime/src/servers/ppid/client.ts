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

export interface CreateOutput {
  status: "submitted" | "duplicate" | "unknown";
  ticket_number: string;
}

export type LookupInput =
  | { ticket_number: string; nik?: never }
  | { ticket_number?: never; nik: string };

export interface SafeStatus {
  record_type: "information_request" | "objection";
  ticket_number: string;
  parent_ticket_number: string | null;
  rincian_informasi: string;
  objection_type: string | null;
  objection_reason: string | null;
  status: string;
  created_at: string;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
}

export type LookupOutput = SafeStatus[];
export type ReconcileInput = { idempotency_key: string };
export type ReconcileOutput = SafeStatus[];

export interface PublicInformationSearchInput {
  search?: string;
  decision?: "all" | "approved" | "rejected";
  page?: number;
  page_size?: number;
  year?: string;
}

export interface PublicInformationItem {
  ticket_number: string;
  rincian_informasi: string;
  status: "approved" | "rejected";
  created_at: string;
  processed_at: string;
}

export interface PublicInformationSearchOutput {
  items: PublicInformationItem[];
  total: number;
  page: number;
  page_size: number;
  years: number[];
}

export interface ServiceStatisticsOutput {
  information_requests: {
    total: number;
    pending: number;
    approved: number;
    rejected: number;
  };
  objections: {
    total: number;
    pending: number;
    responded: number;
  };
}

type PpidHttpResponse = {
  ok: boolean;
  status: number;
  json(): unknown;
};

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

  async #fetch(path: string, init: RequestInit, signal: AbortSignal): Promise<PpidHttpResponse> {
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
      ok: response.ok,
      status: response.status,
      json: () => {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new PpidError(
            "UPSTREAM_CONTRACT_INVALID",
            "Upstream returned malformed JSON",
            false,
          );
        }
      },
    };
  }

  async validate(input: InformationRequestDraft, signal: AbortSignal): Promise<ValidateOutput> {
    const res = await this.#fetch("/integration/v1/information-requests/validate", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    if (!res.ok) throw new PpidError("INVALID_INPUT", `Validation failed: ${res.status}`, false);

    return res.json() as ValidateOutput;
  }

  async create(input: CreateInput, signal: AbortSignal): Promise<CreateOutput> {
    const { idempotency_key, ...draft } = input;

    try {
      const res = await this.#fetch("/integration/v1/information-requests", {
        method: "POST",
        headers: this.#headers({ "Idempotency-Key": idempotency_key }),
        body: JSON.stringify(draft),
      }, signal);

      if (res.status === 409) throw new PpidError("IDEMPOTENCY_CONFLICT", "Idempotency conflict", false);
      if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
      if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
      if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
      if (!res.ok) throw new PpidError("INVALID_INPUT", `Creation failed: ${res.status}`, false);

      return res.json() as CreateOutput;
    } catch (err) {
      if (err instanceof PpidError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new PpidError("MUTATION_RESULT_UNKNOWN", "Mutation timeout — result unknown", false);
      }
      throw new PpidError("TEMPORARY_FAILURE", String(err), true);
    }
  }

  async createObjection(input: CreateObjectionInput, signal: AbortSignal): Promise<CreateOutput> {
    const { idempotency_key, ...draft } = input;

    try {
      const res = await this.#fetch("/integration/v1/objections", {
        method: "POST",
        headers: this.#headers({ "Idempotency-Key": idempotency_key }),
        body: JSON.stringify(draft),
      }, signal);

      if (res.status === 409) throw new PpidError("IDEMPOTENCY_CONFLICT", "Objection already exists or idempotency conflict", false);
      if (res.status === 404) throw new PpidError("NOT_FOUND", "Information request not found", false);
      if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
      if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
      if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
      if (!res.ok) throw new PpidError("INVALID_INPUT", `Objection creation failed: ${res.status}`, false);

      return res.json() as CreateOutput;
    } catch (err) {
      if (err instanceof PpidError) throw err;
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new PpidError("MUTATION_RESULT_UNKNOWN", "Mutation timeout — result unknown", false);
      }
      throw new PpidError("TEMPORARY_FAILURE", String(err), true);
    }
  }

  async lookup(input: LookupInput, signal: AbortSignal): Promise<LookupOutput> {
    const res = await this.#fetch("/integration/v1/information-requests/lookup", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 404) throw new PpidError("NOT_FOUND", "Not found", false);
    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);

    if (!res.ok) throw new PpidError("INVALID_INPUT", `Lookup failed: ${res.status}`, false);

    return res.json() as LookupOutput;
  }

  async searchPublicInformation(
    input: PublicInformationSearchInput,
    signal: AbortSignal,
  ): Promise<PublicInformationSearchOutput> {
    const res = await this.#fetch("/integration/v1/public-information/search", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    if (!res.ok) throw new PpidError("INVALID_INPUT", `Search failed: ${res.status}`, false);

    return res.json() as PublicInformationSearchOutput;
  }

  async getServiceStatistics(signal: AbortSignal): Promise<ServiceStatisticsOutput> {
    const res = await this.#fetch("/integration/v1/statistics", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify({}),
    }, signal);

    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status === 429) throw new PpidError("RATE_LIMITED", "Rate limited", true);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    if (!res.ok) throw new PpidError("INVALID_INPUT", `Statistics failed: ${res.status}`, false);

    return res.json() as ServiceStatisticsOutput;
  }

  async reconcile(input: ReconcileInput, signal: AbortSignal): Promise<ReconcileOutput> {
    const res = await this.#fetch("/integration/v1/information-requests/reconcile", {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(input),
    }, signal);

    if (res.status === 404) throw new PpidError("NOT_FOUND", "Not found", false);
    if (res.status === 401) throw new PpidError("AUTHENTICATION_FAILED", "Auth failed", false);
    if (res.status >= 500) throw new PpidError("TEMPORARY_FAILURE", "Upstream error", true);
    if (!res.ok) throw new PpidError("INVALID_INPUT", `Reconciliation failed: ${res.status}`, false);

    return [res.json() as SafeStatus];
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
