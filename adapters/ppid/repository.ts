import { randomUUID, createHash } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import path from "node:path";

import type { AdapterData, ApplicationDraft, TestApplication } from "./types";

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

export type PpidRepository = {
  create(draft: ApplicationDraft, idempotencyKey: string): Promise<TestApplication>;
  createWithResult(draft: ApplicationDraft, idempotencyKey: string): Promise<CreateApplicationResult>;
  get(reference: string): Promise<{ status: "not_found" } | TestApplication>;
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

function checksum(draft: ApplicationDraft) {
  return createHash("sha256").update(JSON.stringify(draft)).digest("hex");
}

function isApplication(value: unknown): value is TestApplication {
  if (!value || typeof value !== "object") return false;
  const application = value as Record<string, unknown>;
  const draft = application.draft as Record<string, unknown> | undefined;
  return typeof application.reference === "string"
    && typeof application.idempotencyKey === "string"
    && typeof application.inputChecksum === "string"
    && typeof application.createdAt === "string"
    && typeof application.updatedAt === "string"
    && (application.status === "submitted" || application.status === "under_review" || application.status === "completed")
    && !!draft
    && typeof draft.applicantName === "string"
    && typeof draft.email === "string"
    && typeof draft.informationRequested === "string"
    && typeof draft.purpose === "string";
}

function parseData(value: string): AdapterData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new PpidRepositoryDataError();
  }

  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as AdapterData).applications)
    || !(parsed as AdapterData).applications.every(isApplication)) {
    throw new PpidRepositoryDataError();
  }

  return parsed as AdapterData;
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
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return { applications: [] };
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
    writeQueue = result.then(() => undefined, () => undefined);
    return result;
  };

  const createWithResult = (draft: ApplicationDraft, idempotencyKey: string) => enqueue(async () => {
    const persisted = await load();
    const normalizedDraft = normalizeApplicationDraft(draft);
    const inputChecksum = checksum(normalizedDraft);
    const existing = persisted.applications.find((application) => application.idempotencyKey === idempotencyKey);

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
    const nextData = { applications: [...persisted.applications, application] };
    await writeAtomically(nextData);
    data = nextData;
    return { application, duplicate: false };
  });

  return {
    create: async (draft, idempotencyKey) => (await createWithResult(draft, idempotencyKey)).application,
    createWithResult,
    get: async (reference) => {
      const persisted = await load();
      return persisted.applications.find((application) => application.reference === reference) ?? { status: "not_found" };
    },
  };
}
