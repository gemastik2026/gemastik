import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import { encryptAttachmentObject } from "../../src/attachments/crypto";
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

type MockAttachmentRow = {
  id: string;
  conversation_id: string;
  display_name: string;
  declared_mime: string;
  detected_mime: string | null;
  byte_size: number;
  checksum: string;
  state: string;
  object_ref: string;
  object_iv: string;
  object_authentication_tag: string;
  expires_at: Date;
  safe_failure_code: string | null;
  created_at: Date;
  updated_at: Date;
  upload_purpose: "chat" | "form_requirement";
  form_field_key: string | null;
  upload_intent_request_hash: string | null;
};

function createServiceWithRow(
  row: MockAttachmentRow,
  storageValues: Map<string, Buffer>,
  key: Buffer,
) {
  const query = vi.fn((sql: string) => {
    if (sql.includes("from public.agent_conversations")) {
      return Promise.resolve([{ id: row.conversation_id }]);
    }
    return Promise.resolve([row]);
  });
  const storage = {
    buckets: { staging: "staging", attachments: "attachments" },
    putObject: vi.fn(
      (input: { bucket: string; key: string; body: Uint8Array | Buffer | string }) => {
        storageValues.set(`${input.bucket}/${input.key}`, Buffer.from(input.body));
        return Promise.resolve();
      },
    ),
    getObjectBytes: vi.fn((bucket: string, key: string) => {
      const value = storageValues.get(`${bucket}/${key}`);
      return value ? Promise.resolve(Buffer.from(value)) : Promise.reject(new Error("NOT_FOUND"));
    }),
    deleteObject: vi.fn(() => Promise.resolve()),
  };
  const config = {
    getOrThrow: () => ({ GOV_AGENT_ATTACHMENT_KEY: key.toString("base64") }),
  };
  const service = instantiate(AttachmentsService, [{ query }, storage, config]);
  return { service, query, storage };
}

describe("AttachmentsService platform upload and download", () => {
  const conversationId = "10000000-0000-4000-8000-000000000001";
  const bindingHash = "a".repeat(64);
  const key = Buffer.alloc(32, 5);
  const bytes = Buffer.from("Isi lampiran", "utf8");
  function row(overrides: Partial<MockAttachmentRow> = {}): MockAttachmentRow {
    const now = new Date();
    return {
      id: "20000000-0000-4000-8000-000000000001",
      conversation_id: conversationId,
      display_name: "dokumen.txt",
      declared_mime: "text/plain",
      detected_mime: null,
      byte_size: bytes.byteLength,
      checksum: "c".repeat(64),
      state: "uploading",
      object_ref: `staging/${conversationId}/20000000-0000-4000-8000-000000000001`,
      object_iv: "00".repeat(12),
      object_authentication_tag: "00".repeat(16),
      expires_at: new Date(now.getTime() + 60_000),
      safe_failure_code: null,
      created_at: now,
      updated_at: now,
      upload_purpose: "chat",
      form_field_key: null,
      upload_intent_request_hash: null,
      ...overrides,
    };
  }

  it("stores uploaded bytes in staging through the Platform endpoint and validates declaration", async () => {
    const values = new Map<string, Buffer>();
    const attachment = row();
    const { service, storage } = createServiceWithRow(attachment, values, key);
    await expect(
      service.uploadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
        body: bytes,
        contentType: "application/octet-stream",
      }),
    ).resolves.toEqual({ byteLength: bytes.byteLength });
    expect(storage.putObject).toHaveBeenCalledWith({
      bucket: "staging",
      key: attachment.object_ref,
      body: bytes,
      contentType: "text/plain",
    });
    expect(values.get(`staging/${attachment.object_ref}`)).toEqual(bytes);

    await expectAppError(
      service.uploadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
        body: Buffer.from("pendek", "utf8"),
        contentType: "application/octet-stream",
      }),
      422,
      "BYTE_SIZE_MISMATCH",
    );
    await expectAppError(
      service.uploadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
        body: bytes,
        contentType: "image/png",
      }),
      415,
      "CONTENT_TYPE_MISMATCH",
    );
    const expired = createServiceWithRow(
      row({ expires_at: new Date(Date.now() - 1000) }),
      values,
      key,
    );
    await expectAppError(
      expired.service.uploadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
        body: bytes,
        contentType: "application/octet-stream",
      }),
      410,
      "UPLOAD_EXPIRED",
    );
    const ready = createServiceWithRow(row({ state: "ready" }), values, key);
    await expectAppError(
      ready.service.uploadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
        body: bytes,
        contentType: "application/octet-stream",
      }),
      409,
      "UPLOAD_STATE_CONFLICT",
    );
  });

  it("decrypts and returns only owned finalized attachments with display metadata", async () => {
    const encrypted = encryptAttachmentObject(bytes, key, {
      conversationId,
      attachmentId: "20000000-0000-4000-8000-000000000001",
      purpose: "original",
    });
    const values = new Map<string, Buffer>([
      [
        `attachments/encrypted/${conversationId}/20000000-0000-4000-8000-000000000001`,
        Buffer.from(encrypted.ciphertext),
      ],
    ]);
    const attachment = row({
      state: "ready",
      object_ref: `encrypted/${conversationId}/20000000-0000-4000-8000-000000000001`,
      object_iv: Buffer.from(encrypted.iv).toString("hex"),
      object_authentication_tag: Buffer.from(encrypted.authenticationTag).toString("hex"),
      detected_mime: "text/plain",
    });
    const { service } = createServiceWithRow(attachment, values, key);
    await expect(
      service.downloadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
      }),
    ).resolves.toEqual({
      bytes,
      contentType: "text/plain",
      displayName: "dokumen.txt",
    });
    const uploading = createServiceWithRow({ ...attachment, state: "uploading" }, values, key);
    await expectAppError(
      uploading.service.downloadContent({
        conversationId,
        attachmentId: attachment.id,
        bindingHash,
      }),
      409,
      "ATTACHMENT_NOT_READY",
    );
  });
});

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
