import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DataSource, QueryRunner } from "typeorm";
import { decryptAttachmentObject } from "../../src/attachments/crypto";
import { AttachmentsService } from "../../src/attachments/attachments.service";
import { AppError } from "../../src/common/errors";
import { createDataSource } from "../../src/database/data-source";
import { instantiate, maybeValue, requiredValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];

type PresignInput = {
  bucket: string;
  key: string;
  contentType: string;
};

type PutObjectInput = {
  bucket: string;
  key: string;
  body: Uint8Array | Buffer | string;
  contentType?: string | undefined;
};

type AttachmentInput = {
  conversationId: string;
  bindingHash: string;
  displayName: string;
  declaredMime: string;
  declaredBytes: number;
  idempotencyKey: string;
  purpose?: "chat" | "form_requirement" | undefined;
  formFieldKey?: string | null | undefined;
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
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

describe.skipIf(!url)("attachment upload lifecycle", () => {
  let dataSource: DataSource;
  let runner: QueryRunner;
  let service: AttachmentsService;
  let conversationId = "";
  let otherConversationId = "";
  let binding = "";
  let otherBinding = "";
  const key = Buffer.alloc(32, 9);
  const stagingBucket = "test-attachment-staging";
  const attachmentsBucket = "test-attachment-files";
  const objects = new Map<string, Buffer>();
  const presignCalls: PresignInput[] = [];
  const getCalls: Array<{ bucket: string; key: string }> = [];
  const putCalls: Array<{ bucket: string; key: string; contentType: string | undefined }> = [];
  const deleteCalls: Array<{ bucket: string; key: string }> = [];
  const storage = {
    buckets: { staging: stagingBucket, attachments: attachmentsBucket },
    presignUpload(input: PresignInput) {
      presignCalls.push(input);
      return Promise.resolve({
        url: `https://storage.test/${input.bucket}/${input.key}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
    },
    getObjectBytes(bucket: string, objectKey: string) {
      getCalls.push({ bucket, key: objectKey });
      const value = objects.get(`${bucket}/${objectKey}`);
      if (!value) return Promise.reject(new Error("OBJECT_NOT_FOUND"));
      return Promise.resolve(Buffer.from(value));
    },
    putObject(input: PutObjectInput) {
      putCalls.push({
        bucket: input.bucket,
        key: input.key,
        contentType: input.contentType,
      });
      objects.set(`${input.bucket}/${input.key}`, Buffer.from(input.body));
      return Promise.resolve();
    },
    deleteObject(bucket: string, objectKey: string) {
      deleteCalls.push({ bucket, key: objectKey });
      objects.delete(`${bucket}/${objectKey}`);
      return Promise.resolve();
    },
  };

  function q<T = unknown>(sql: string, params?: unknown[]): Promise<T> {
    return runner.manager.query<T>(sql, params);
  }

  function baseInput(overrides: Partial<AttachmentInput> = {}): AttachmentInput {
    return {
      conversationId,
      bindingHash: binding,
      displayName: "dokumen.txt",
      declaredMime: "text/plain",
      declaredBytes: 16,
      idempotencyKey: `intent-${randomUUID()}`,
      ...overrides,
    };
  }

  async function createIntentWithStaging(
    input: AttachmentInput,
    bytes: Buffer,
  ): Promise<{ attachmentId: string; uploadUrl: string; expiresAt: string }> {
    const intent = await service.createUploadIntent(input);
    objects.set(`${stagingBucket}/staging/${input.conversationId}/${intent.attachmentId}`, bytes);
    return intent;
  }

  beforeEach(() => {
    objects.clear();
    presignCalls.length = 0;
    getCalls.length = 0;
    putCalls.length = 0;
    deleteCalls.length = 0;
  });

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    await runner.connect();
    const agents = await q<Array<{ id: string }>>(
      `select id from public.agents order by created_at limit 1`,
    );
    const agentId = requiredValue(agents[0]?.id);
    binding = sha256(`attachment-owner-${randomUUID()}`);
    otherBinding = sha256(`attachment-other-${randomUUID()}`);
    const rows = await q<Array<{ id: string }>>(
      `insert into public.agent_conversations
         (binding_hash, agent_id, public_state, expires_at)
       values ($1, $2, 'active', now() + interval '1 hour'),
              ($3, $2, 'active', now() + interval '1 hour')
       returning id`,
      [binding, agentId, otherBinding],
    );
    conversationId = requiredValue(rows[0]).id;
    otherConversationId = requiredValue(rows[1]).id;
    const config = {
      getOrThrow: () => ({
        GOV_AGENT_ATTACHMENT_KEY: key.toString("base64"),
      }),
    };
    service = instantiate(AttachmentsService, [dataSource, storage, config]);
  });

  afterEach(async () => {
    if (!conversationId || !otherConversationId) return;
    await q(`delete from public.agent_attachments where conversation_id = any($1::uuid[])`, [
      [conversationId, otherConversationId],
    ]);
  });

  afterAll(async () => {
    const activeRunner = maybeValue(runner);
    const source = maybeValue(dataSource);
    if (activeRunner && conversationId && otherConversationId) {
      await activeRunner
        .query(`delete from public.agent_attachments where conversation_id = any($1::uuid[])`, [
          [conversationId, otherConversationId],
        ])
        .catch(() => undefined);
      await activeRunner
        .query(`delete from public.agent_conversations where id = any($1::uuid[])`, [
          [conversationId, otherConversationId],
        ])
        .catch(() => undefined);
    }
    await activeRunner?.release();
    await source?.destroy();
  });

  it("creates an upload intent idempotently and rejects hash or state conflicts", async () => {
    const input = baseInput({
      purpose: "form_requirement",
      formFieldKey: "ktp",
      declaredBytes: 1024,
      declaredMime: "application/pdf",
      displayName: "ktp.pdf",
    });

    const first = await service.createUploadIntent(input);
    expect(first.uploadUrl).toBe(
      `https://storage.test/${stagingBucket}/staging/${conversationId}/${first.attachmentId}`,
    );
    expect(Number.isNaN(Date.parse(first.expiresAt))).toBe(false);
    expect(presignCalls).toHaveLength(1);

    const rows = await q<
      Array<{
        state: string;
        byte_size: string | number;
        checksum: string;
        upload_purpose: string;
        form_field_key: string | null;
      }>
    >(
      `select state, byte_size, checksum, upload_purpose, form_field_key
         from public.agent_attachments
        where id = $1`,
      [first.attachmentId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "uploading",
      upload_purpose: "form_requirement",
      form_field_key: "ktp",
      checksum: sha256(input.idempotencyKey),
    });
    expect(Number(rows[0]?.byte_size)).toBe(input.declaredBytes);

    const replay = await service.createUploadIntent(input);
    expect(replay).toEqual(first);
    expect(presignCalls).toHaveLength(2);
    const count = await q<Array<{ count: string }>>(
      `select count(*)::text from public.agent_attachments
        where conversation_id = $1 and upload_intent_key = $2`,
      [conversationId, input.idempotencyKey],
    );
    expect(count[0]?.count).toBe("1");

    await expectAppError(
      service.createUploadIntent({ ...input, displayName: "ktp-lain.pdf" }),
      409,
      "UPLOAD_INTENT_CONFLICT",
    );

    await q(`update public.agent_attachments set state = 'ready' where id = $1`, [
      first.attachmentId,
    ]);
    await expectAppError(service.createUploadIntent(input), 409, "UPLOAD_INTENT_CONFLICT");
  });

  it("rejects create, finalize, and status requests from another conversation owner", async () => {
    const input = baseInput({ idempotencyKey: `ownership-${randomUUID()}` });
    const bytes = Buffer.from("Isi lampiran uji", "utf8");
    input.declaredBytes = bytes.byteLength;

    await expectAppError(
      service.createUploadIntent({ ...input, bindingHash: otherBinding }),
      404,
      "CONVERSATION_NOT_FOUND",
    );
    const intent = await createIntentWithStaging(input, bytes);

    await expectAppError(
      service.finalizeUpload({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: otherBinding,
        idempotencyKey: input.idempotencyKey,
      }),
      404,
      "CONVERSATION_NOT_FOUND",
    );
    await expectAppError(
      service.finalizeUpload({
        conversationId: otherConversationId,
        attachmentId: intent.attachmentId,
        bindingHash: otherBinding,
        idempotencyKey: input.idempotencyKey,
      }),
      404,
      "NOT_FOUND",
    );
    await expectAppError(
      service.status({
        conversationId: otherConversationId,
        attachmentId: intent.attachmentId,
        bindingHash: otherBinding,
      }),
      404,
      "NOT_FOUND",
    );
    await expectAppError(
      service.status({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: otherBinding,
      }),
      404,
      "CONVERSATION_NOT_FOUND",
    );
    expect(getCalls).toHaveLength(0);
    expect(putCalls).toHaveLength(0);
  });

  it("finalizes a text upload atomically, makes it idempotent, and reports ready status", async () => {
    const bytes = Buffer.from("Isi lampiran uji", "utf8");
    const input = baseInput({ idempotencyKey: `finalize-text-${randomUUID()}` });
    input.declaredBytes = bytes.byteLength;
    const intent = await createIntentWithStaging(input, bytes);
    const finalizeInput = {
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
      idempotencyKey: input.idempotencyKey,
    };

    await service.finalizeUpload(finalizeInput);

    const rows = await q<
      Array<{
        state: string;
        detected_mime: string | null;
        byte_size: string | number;
        checksum: string;
        object_ref: string;
        object_iv: string;
        object_authentication_tag: string;
      }>
    >(
      `select state, detected_mime, byte_size, checksum, object_ref,
              object_iv, object_authentication_tag
         from public.agent_attachments
        where id = $1`,
      [intent.attachmentId],
    );
    const row = requiredValue(rows[0]);
    expect(row.state).toBe("ready");
    expect(row.detected_mime).toBe("text/plain");
    expect(Number(row.byte_size)).toBe(bytes.byteLength);
    expect(row.checksum).toBe(sha256(bytes));
    expect(row.object_ref).toBe(`encrypted/${conversationId}/${intent.attachmentId}`);
    expect(row.object_iv).toHaveLength(24);
    expect(row.object_authentication_tag).toHaveLength(32);

    const stored = requiredValue(objects.get(`${attachmentsBucket}/${row.object_ref}`));
    const decrypted = decryptAttachmentObject(
      {
        ciphertext: new Uint8Array(stored),
        iv: Buffer.from(row.object_iv, "hex"),
        authenticationTag: Buffer.from(row.object_authentication_tag, "hex"),
      },
      key,
      {
        conversationId,
        attachmentId: intent.attachmentId,
        purpose: "original",
      },
    );
    expect(Buffer.from(decrypted)).toEqual(bytes);
    expect(putCalls).toEqual([
      {
        bucket: attachmentsBucket,
        key: row.object_ref,
        contentType: "application/octet-stream",
      },
    ]);
    expect(deleteCalls).toContainEqual({
      bucket: stagingBucket,
      key: `staging/${conversationId}/${intent.attachmentId}`,
    });
    expect(objects.has(`${stagingBucket}/staging/${conversationId}/${intent.attachmentId}`)).toBe(
      false,
    );

    await service.finalizeUpload(finalizeInput);
    expect(getCalls).toHaveLength(1);
    expect(putCalls).toHaveLength(1);
    expect(presignCalls).toHaveLength(1);

    await expect(
      service.status({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
    ).resolves.toEqual({
      transportState: "ready",
      contextState: "ready",
      failureCode: null,
    });
  });

  it("marks a finalized file with mismatched MIME as failed and does not persist it", async () => {
    const input = baseInput({
      declaredMime: "image/png",
      declaredBytes: 12,
      idempotencyKey: `mismatch-${randomUUID()}`,
    });
    const intent = await createIntentWithStaging(input, Buffer.from("bukan gambar", "utf8"));

    await expectAppError(
      service.finalizeUpload({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
        idempotencyKey: input.idempotencyKey,
      }),
      422,
      "MIME_MISMATCH",
    );

    expect(putCalls).toHaveLength(0);
    expect(deleteCalls).toHaveLength(0);
    const rows = await q<Array<{ state: string; safe_failure_code: string | null }>>(
      `select state, safe_failure_code from public.agent_attachments where id = $1`,
      [intent.attachmentId],
    );
    expect(rows[0]).toMatchObject({
      state: "failed",
      safe_failure_code: "MIME_MISMATCH",
    });

    await expectAppError(
      service.retryProcessing({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
      409,
      "NOT_RETRYABLE",
    );
  });

  it("creates parseable PDF artifacts and parse jobs, exposes status, and retries failed parsing", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");
    const input = baseInput({
      displayName: "permohonan.pdf",
      declaredMime: "application/pdf",
      declaredBytes: pdf.byteLength,
      idempotencyKey: `parse-${randomUUID()}`,
    });
    const intent = await createIntentWithStaging(input, pdf);

    await service.finalizeUpload({
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
      idempotencyKey: input.idempotencyKey,
    });

    const attachments = await q<Array<{ detected_mime: string | null; state: string }>>(
      `select detected_mime, state from public.agent_attachments where id = $1`,
      [intent.attachmentId],
    );
    expect(attachments[0]).toMatchObject({
      detected_mime: "application/pdf",
      state: "ready",
    });

    const artifacts = async () =>
      q<Array<{ processing_state: string; safe_failure_code: string | null }>>(
        `select processing_state, safe_failure_code
           from public.agent_attachment_artifacts
          where attachment_id = $1`,
        [intent.attachmentId],
      );
    const jobs = async () =>
      q<Array<{ job_kind: string; idempotency_key: string }>>(
        `select job_kind, idempotency_key
           from public.agent_attachment_jobs
          where attachment_id = $1
          order by created_at, id`,
        [intent.attachmentId],
      );
    expect(await artifacts()).toEqual([{ processing_state: "pending", safe_failure_code: null }]);
    expect(await jobs()).toEqual([
      {
        job_kind: "parse_document",
        idempotency_key: `parse-${intent.attachmentId}-${sha256(pdf)}`,
      },
    ]);

    await expect(
      service.status({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
    ).resolves.toEqual({
      transportState: "ready",
      contextState: "pending",
      failureCode: null,
    });

    await q(
      `update public.agent_attachment_artifacts
          set processing_state = 'failed', safe_failure_code = 'PARSER_UNAVAILABLE'
        where attachment_id = $1`,
      [intent.attachmentId],
    );
    await expect(
      service.status({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
    ).resolves.toEqual({
      transportState: "ready",
      contextState: "failed",
      failureCode: "PARSER_UNAVAILABLE",
    });

    await service.retryProcessing({
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
    });
    expect(await artifacts()).toEqual([{ processing_state: "pending", safe_failure_code: null }]);
    const retriedJobs = await jobs();
    expect(retriedJobs).toHaveLength(2);
    expect(retriedJobs[0]).toEqual({
      job_kind: "parse_document",
      idempotency_key: `parse-${intent.attachmentId}-${sha256(pdf)}`,
    });
    expect(retriedJobs[1]?.job_kind).toBe("parse_document");
    expect(retriedJobs[1]?.idempotency_key).toMatch(
      new RegExp(`^parse-retry-${intent.attachmentId}-`),
    );

    await expectAppError(
      service.retryProcessing({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
      409,
      "NOT_RETRYABLE",
    );
  });

  it("keeps form requirement PDFs private from chat parsing and reports form status", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "utf8");
    const input = baseInput({
      displayName: "ktp.pdf",
      declaredMime: "application/pdf",
      declaredBytes: pdf.byteLength,
      purpose: "form_requirement",
      formFieldKey: "ktp",
      idempotencyKey: `form-pdf-${randomUUID()}`,
    });
    const intent = await createIntentWithStaging(input, pdf);

    await service.finalizeUpload({
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
      idempotencyKey: input.idempotencyKey,
    });

    const artifacts = await q<Array<{ processing_state: string }>>(
      `select processing_state from public.agent_attachment_artifacts where attachment_id = $1`,
      [intent.attachmentId],
    );
    const jobs = await q<Array<{ job_kind: string }>>(
      `select job_kind from public.agent_attachment_jobs where attachment_id = $1`,
      [intent.attachmentId],
    );
    expect(artifacts).toEqual([]);
    expect(jobs).toEqual([]);

    await expect(
      service.status({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
    ).resolves.toEqual({
      transportState: "ready",
      contextState: "unavailable",
      failureCode: null,
      purpose: "form_requirement",
      fieldKey: "ktp",
    });
  });

  it("retries transient failures with a virus scan job and rejects repeated retry", async () => {
    const input = baseInput({ idempotencyKey: `retry-transient-${randomUUID()}` });
    const intent = await service.createUploadIntent(input);
    await q(
      `update public.agent_attachments
          set state = 'failed', safe_failure_code = 'TRANSIENT_ERROR'
        where id = $1`,
      [intent.attachmentId],
    );

    await service.retryProcessing({
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
    });

    const rows = await q<Array<{ state: string; safe_failure_code: string | null }>>(
      `select state, safe_failure_code from public.agent_attachments where id = $1`,
      [intent.attachmentId],
    );
    expect(rows[0]).toEqual({ state: "processing", safe_failure_code: null });
    const jobs = await q<Array<{ job_kind: string; idempotency_key: string }>>(
      `select job_kind, idempotency_key from public.agent_attachment_jobs
        where attachment_id = $1`,
      [intent.attachmentId],
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.job_kind).toBe("virus_scan");
    expect(jobs[0]?.idempotency_key).toMatch(new RegExp(`^retry-${intent.attachmentId}-`));

    await expectAppError(
      service.retryProcessing({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
      409,
      "NOT_RETRYABLE",
    );
  });

  it("deletes an owned finalized attachment from storage and database while rejecting non-owners", async () => {
    const bytes = Buffer.from("hapus saya", "utf8");
    const input = baseInput({ idempotencyKey: `delete-${randomUUID()}` });
    input.declaredBytes = bytes.byteLength;
    const intent = await createIntentWithStaging(input, bytes);
    await service.finalizeUpload({
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
      idempotencyKey: input.idempotencyKey,
    });
    const objectKey = `encrypted/${conversationId}/${intent.attachmentId}`;
    deleteCalls.length = 0;

    await expectAppError(
      service.deleteAttachment({
        conversationId: otherConversationId,
        attachmentId: intent.attachmentId,
        bindingHash: otherBinding,
      }),
      404,
      "NOT_FOUND",
    );
    expect(objects.has(`${attachmentsBucket}/${objectKey}`)).toBe(true);

    await service.deleteAttachment({
      conversationId,
      attachmentId: intent.attachmentId,
      bindingHash: binding,
    });

    expect(deleteCalls).toEqual([{ bucket: attachmentsBucket, key: objectKey }]);
    expect(objects.has(`${attachmentsBucket}/${objectKey}`)).toBe(false);
    const rows = await q<Array<{ id: string }>>(
      `select id from public.agent_attachments where id = $1`,
      [intent.attachmentId],
    );
    expect(rows).toEqual([]);
    await expectAppError(
      service.status({
        conversationId,
        attachmentId: intent.attachmentId,
        bindingHash: binding,
      }),
      404,
      "NOT_FOUND",
    );
  });
});
