import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import { MAX_ATTACHMENT_FILE_BYTES } from "../../src/attachments/inspection";
import { AttachmentsService } from "../../src/attachments/attachments.service";
import { AppError } from "../../src/common/errors";

type IntentInput = {
  conversationId: string;
  bindingHash: string;
  displayName: string;
  declaredMime: string;
  declaredBytes: number;
  idempotencyKey: string;
  purpose?: "chat" | "form_requirement" | undefined;
  formFieldKey?: string | null | undefined;
};

const baseInput: IntentInput = {
  conversationId: "10000000-0000-4000-8000-000000000001",
  bindingHash: "a".repeat(64),
  displayName: "dokumen.pdf",
  declaredMime: "application/pdf",
  declaredBytes: 1024,
  idempotencyKey: "intent-validasi",
  purpose: "form_requirement",
  formFieldKey: "ktp",
};

function createServiceWithoutDatabase() {
  const query = vi.fn(() => Promise.reject(new Error("Database tidak boleh disentuh")));
  const storage = {
    buckets: { staging: "staging", attachments: "attachments" },
    presignUpload: vi.fn(() => Promise.reject(new Error("Storage tidak boleh disentuh"))),
    getObjectBytes: vi.fn(() => Promise.reject(new Error("Storage tidak boleh disentuh"))),
    putObject: vi.fn(() => Promise.reject(new Error("Storage tidak boleh disentuh"))),
    deleteObject: vi.fn(() => Promise.reject(new Error("Storage tidak boleh disentuh"))),
  };
  const config = {
    getOrThrow: () => ({
      GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 1).toString("base64"),
    }),
  };
  const service = instantiate(AttachmentsService, [{ query }, storage, config]);
  return { service, query, storage };
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AppError);
  if (!(error instanceof AppError)) throw new Error("Bukan AppError");
  expect(error.status).toBe(status);
  expect(error.code).toBe(code);
}

describe("AttachmentsService pure input validation", () => {
  it("rejects declaredBytes above 50 MiB with 413 before touching storage or database", async () => {
    const { service, query, storage } = createServiceWithoutDatabase();

    await expectAppError(
      service.createUploadIntent({
        ...baseInput,
        purpose: "chat",
        formFieldKey: null,
        declaredBytes: MAX_ATTACHMENT_FILE_BYTES + 1,
      }),
      413,
      "FILE_TOO_LARGE",
    );

    expect(query).not.toHaveBeenCalled();
    expect(storage.presignUpload).not.toHaveBeenCalled();
  });

  it("rejects form_requirement without a valid formFieldKey with 400", async () => {
    const { service, query, storage } = createServiceWithoutDatabase();
    const invalidFieldKeys: Array<string | null | undefined> = [
      undefined,
      null,
      "",
      "KTP",
      "1ktp",
      "ktp.pdf",
      "a".repeat(81),
    ];

    for (const formFieldKey of invalidFieldKeys) {
      await expectAppError(
        service.createUploadIntent({ ...baseInput, formFieldKey }),
        400,
        "INVALID_REQUEST",
      );
    }

    expect(query).not.toHaveBeenCalled();
    expect(storage.presignUpload).not.toHaveBeenCalled();
  });
});
