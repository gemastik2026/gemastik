import { randomUUID, createHash } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import path from "node:path";

import type {
  AdapterData,
  ApplicationDraft,
  InformationRequestDraft,
  PermohonanInfo,
  PermohonanRecord,
  TestApplication,
} from "./types.js";

export class PpidIdempotencyConflictError extends Error {
  readonly code = "IDEMPOTENCY_CONFLICT";

  constructor() {
    super("An idempotency key cannot be reused with different input.");
    this.name = "PpidIdempotencyConflictError";
  }
}

export class PpidRepositoryDataError extends Error {
  constructor() {
    super("The PPID adapter data file is invalid.");
    this.name = "PpidRepositoryDataError";
  }
}

export type CreateApplicationResult = {
  application: TestApplication;
  duplicate: boolean;
};

export type CreatePermohonanResult = {
  permohonan: PermohonanRecord;
  duplicate: boolean;
};

export type PpidRepository = {
  create(draft: ApplicationDraft, idempotencyKey: string): Promise<TestApplication>;
  createWithResult(
    draft: ApplicationDraft,
    idempotencyKey: string,
  ): Promise<CreateApplicationResult>;
  get(reference: string): Promise<{ status: "not_found" } | TestApplication>;
  createPermohonan(
    draft: InformationRequestDraft,
    idempotencyKey: string,
  ): Promise<CreatePermohonanResult>;
  lookupStatus(ticketNumber?: string, nik?: string): Promise<PermohonanInfo[]>;
  reconcile(ticketNumber: string): Promise<PermohonanInfo | null>;
};

function normalizeField(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

export function normalizeApplicationDraft(draft: ApplicationDraft): ApplicationDraft {
  return {
    applicantName: normalizeField(draft.applicantName),
    email: normalizeField(draft.email).toLowerCase(),
    informationRequested: normalizeField(draft.informationRequested),
    purpose: normalizeField(draft.purpose),
  };
}

export function normalizeInformationRequestDraft(
  draft: InformationRequestDraft,
): InformationRequestDraft {
  return {
    nama_lengkap: normalizeField(draft.nama_lengkap),
    nik: normalizeField(draft.nik),
    alamat: normalizeField(draft.alamat),
    pekerjaan: normalizeField(draft.pekerjaan),
    no_telpon: normalizeField(draft.no_telpon),
    email: normalizeField(draft.email).toLowerCase(),
    rincian_informasi: normalizeField(draft.rincian_informasi),
    tujuan_penggunaan: normalizeField(draft.tujuan_penggunaan),
    cara_memperoleh: normalizeField(draft.cara_memperoleh),
    cara_mendapatkan_salinan: normalizeField(draft.cara_mendapatkan_salinan),
  };
}

function checksum(draft: ApplicationDraft) {
  return createHash("sha256").update(JSON.stringify(draft)).digest("hex");
}

function checksumDraft(draft: InformationRequestDraft) {
  return createHash("sha256").update(JSON.stringify(draft)).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isApplication(value: unknown): value is TestApplication {
  if (!isRecord(value)) return false;
  const draft = value["draft"];
  if (!isRecord(draft)) return false;
  return (
    typeof value["reference"] === "string" &&
    typeof value["idempotencyKey"] === "string" &&
    typeof value["inputChecksum"] === "string" &&
    typeof value["createdAt"] === "string" &&
    typeof value["updatedAt"] === "string" &&
    (value["status"] === "submitted" ||
      value["status"] === "under_review" ||
      value["status"] === "completed") &&
    typeof draft["applicantName"] === "string" &&
    typeof draft["email"] === "string" &&
    typeof draft["informationRequested"] === "string" &&
    typeof draft["purpose"] === "string"
  );
}

function isPermohonan(value: unknown): value is PermohonanRecord {
  if (!isRecord(value)) return false;
  const draft = value["draft"];
  if (!isRecord(draft)) return false;
  return (
    typeof value["ticket_number"] === "string" &&
    typeof value["idempotency_key"] === "string" &&
    typeof value["input_checksum"] === "string" &&
    typeof value["createdAt"] === "string" &&
    typeof value["updatedAt"] === "string" &&
    (value["status"] === "submitted" ||
      value["status"] === "under_review" ||
      value["status"] === "completed" ||
      value["status"] === "rejected") &&
    typeof draft["nama_lengkap"] === "string" &&
    typeof draft["nik"] === "string" &&
    typeof draft["alamat"] === "string" &&
    typeof draft["pekerjaan"] === "string" &&
    typeof draft["no_telpon"] === "string" &&
    typeof draft["email"] === "string" &&
    typeof draft["rincian_informasi"] === "string" &&
    typeof draft["tujuan_penggunaan"] === "string" &&
    typeof draft["cara_memperoleh"] === "string" &&
    typeof draft["cara_mendapatkan_salinan"] === "string"
  );
}

function isApplicationArray(value: unknown): value is TestApplication[] {
  return Array.isArray(value) && value.every(isApplication);
}

function isPermohonanArray(value: unknown): value is PermohonanRecord[] {
  return Array.isArray(value) && value.every(isPermohonan);
}

function toPermohonanInfo(record: PermohonanRecord): PermohonanInfo {
  return {
    ticket_number: record.ticket_number,
    rincian_informasi: record.draft.rincian_informasi,
    status: record.status,
    created_at: record.createdAt,
    processed_at: record.processed_at,
    admin_response: record.admin_response,
    rejection_reason: record.rejection_reason,
  };
}

function parseData(value: string): AdapterData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new PpidRepositoryDataError();
  }

  if (!isRecord(parsed)) throw new PpidRepositoryDataError();

  const applications = parsed["applications"];
  if (!isApplicationArray(applications)) {
    throw new PpidRepositoryDataError();
  }

  const permohonansValue = parsed["permohonans"];
  const permohonans = isPermohonanArray(permohonansValue) ? permohonansValue : [];

  return { applications, permohonans };
}

export function createPpidRepository(dataFile: string): PpidRepository {
  let data: AdapterData | undefined;
  let loadPromise: Promise<AdapterData> | undefined;
  let writeQueue = Promise.resolve();

  const load = async () => {
    if (data) return data;
    if (!loadPromise) {
      loadPromise = readFile(dataFile, "utf8")
        .then(parseData)
        .catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error["code"] === "ENOENT")
            return { applications: [], permohonans: [] };
          throw error;
        });
    }
    data = await loadPromise;
    return data;
  };

  const writeAtomically = async (nextData: AdapterData) => {
    await mkdir(path.dirname(dataFile), { recursive: true });
    const temporaryFile = `${dataFile}.tmp`;
    const handle = await open(temporaryFile, "w");
    try {
      await handle.writeFile(JSON.stringify(nextData));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryFile, dataFile);
  };

  const enqueue = <T>(operation: () => Promise<T>) => {
    const result = writeQueue.then(operation, operation);
    writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const createWithResult = (draft: ApplicationDraft, idempotencyKey: string) =>
    enqueue(async () => {
      const persisted = await load();
      const normalizedDraft = normalizeApplicationDraft(draft);
      const inputChecksum = checksum(normalizedDraft);
      const existing = persisted.applications.find(
        (application: TestApplication) => application.idempotencyKey === idempotencyKey,
      );

      if (existing) {
        if (existing.inputChecksum !== inputChecksum) throw new PpidIdempotencyConflictError();
        return { application: existing, duplicate: true };
      }

      const now = new Date().toISOString();
      const application: TestApplication = {
        reference: `PPID-TEST-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`,
        draft: normalizedDraft,
        status: "submitted",
        idempotencyKey,
        inputChecksum,
        createdAt: now,
        updatedAt: now,
      };
      const nextData = {
        applications: [...persisted.applications, application],
        permohonans: persisted.permohonans,
      };
      await writeAtomically(nextData);
      data = nextData;
      return { application, duplicate: false };
    });

  const createPermohonan = (draft: InformationRequestDraft, idempotencyKey: string) =>
    enqueue(async () => {
      const persisted = await load();
      const normalizedDraft = normalizeInformationRequestDraft(draft);
      const inputChecksum = checksumDraft(normalizedDraft);
      const existing = persisted.permohonans.find(
        (p: PermohonanRecord) => p.idempotency_key === idempotencyKey,
      );

      if (existing) {
        if (existing.input_checksum !== inputChecksum) throw new PpidIdempotencyConflictError();
        return { permohonan: existing, duplicate: true };
      }

      const now = new Date().toISOString();
      const permohonan: PermohonanRecord = {
        ticket_number: `PPID-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`,
        draft: normalizedDraft,
        status: "submitted",
        idempotency_key: idempotencyKey,
        input_checksum: inputChecksum,
        createdAt: now,
        updatedAt: now,
        processed_at: null,
        admin_response: null,
        rejection_reason: null,
      };
      const nextData = {
        applications: persisted.applications,
        permohonans: [...persisted.permohonans, permohonan],
      };
      await writeAtomically(nextData);
      data = nextData;
      return { permohonan, duplicate: false };
    });

  return {
    create: async (draft, idempotencyKey) =>
      (await createWithResult(draft, idempotencyKey)).application,
    createWithResult,
    get: async (reference) => {
      const persisted = await load();
      return (
        persisted.applications.find(
          (application: TestApplication) => application.reference === reference,
        ) ?? { status: "not_found" }
      );
    },
    createPermohonan,
    lookupStatus: async (ticketNumber, nik) => {
      const persisted = await load();
      let records = persisted.permohonans;
      if (ticketNumber) {
        records = records.filter((r: PermohonanRecord) => r.ticket_number === ticketNumber);
      }
      if (nik) {
        records = records.filter((r: PermohonanRecord) => r.draft.nik === nik);
      }
      return records.map(toPermohonanInfo);
    },
    reconcile: async (ticketNumber) => {
      const persisted = await load();
      const record = persisted.permohonans.find(
        (r: PermohonanRecord) => r.ticket_number === ticketNumber,
      );
      return record ? toPermohonanInfo(record) : null;
    },
  };
}
