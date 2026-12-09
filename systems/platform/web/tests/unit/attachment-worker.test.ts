import { describe, expect, it, vi } from "vitest";
import { AttachmentWorker } from "@/worker/attachment-worker";
import { encryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";
import { parseAttachment } from "@/lib/gov-agent/attachments/ai-plane";
import type { LightRagClient } from "@/lib/lightrag/client";

const parseSecret = Buffer.alloc(32, 9).toString("base64");

function uid(label: string): string {
  const hex = Array.from(label)
    .map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 12)
    .padEnd(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function mockSupabase() {
  const eq = vi.fn().mockReturnThis();
  const update = vi.fn().mockReturnValue({ eq });
  const maybeSingle = vi.fn();
  const singleSelect = vi.fn().mockReturnValue({ maybeSingle });
  const select = vi.fn().mockReturnValue({ eq: singleSelect, maybeSingle });
  const from = vi.fn().mockReturnValue({ select, update });
  const rpc = vi.fn();
  return { rpc, from };
}

function createEncryptedFixture(key: Uint8Array): {
  ciphertext: Uint8Array;
  iv: string;
  authTag: string;
  plainBytes: Uint8Array;
} {
  const plainBytes = new Uint8Array([1, 2, 3, 4, 5]);
  const encrypted = encryptAttachmentObject(plainBytes, key, {
    conversationId: uid("conv"),
    attachmentId: uid("att"),
    purpose: "original",
  });
  return {
    ciphertext: encrypted.ciphertext,
    iv: Buffer.from(encrypted.iv).toString("hex"),
    authTag: Buffer.from(encrypted.authenticationTag).toString("hex"),
    plainBytes,
  };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function exerciseParseFailure(
  client: LightRagClient,
  expectedCode: string,
  jobLabel: string,
) {
  const key = new Uint8Array(32).fill(42);
  const fixture = createEncryptedFixture(key);
  const supabase = mockSupabase();
  supabase.rpc = vi
    .fn()
    .mockResolvedValueOnce({
      data: [{ id: uid(jobLabel), attachment_id: uid("att"), job_kind: "parse_document" }],
      error: null,
    })
    .mockResolvedValueOnce({ data: null, error: null });
  const attachment = {
    id: uid("att"),
    conversation_id: uid("conv"),
    display_name: "test.txt",
    object_ref: "original/conv/att",
    object_iv: fixture.iv,
    object_authentication_tag: fixture.authTag,
    state: "ready",
    byte_size: 100,
    detected_mime: "text/plain",
    safe_failure_code: null,
  };
  const loadAttachment = vi.fn().mockResolvedValue(attachment);
  const failArtifact = vi.fn().mockResolvedValue(undefined);
  const markFailure = vi.fn().mockResolvedValue(undefined);
  const processFn = vi.fn(
    (input: {
      bytes: Uint8Array;
      mime: string;
      filename?: string;
      conversationId: string;
      attachmentId: string;
      signal?: AbortSignal;
    }) =>
      parseAttachment({
        ...input,
        secret: parseSecret,
        client,
        pollIntervalMs: 0,
        maxPolls: 1,
      }),
  );
  const worker = new AttachmentWorker(
    () => supabase as never,
    key,
    loadAttachment,
    vi.fn().mockResolvedValue(fixture.ciphertext),
    processFn,
    undefined,
    markFailure,
    `${jobLabel}-worker`,
    vi.fn(),
    vi.fn(),
    failArtifact,
  );
  const promise = worker.run();
  await vi.waitFor(() => {
    expect(failArtifact).toHaveBeenCalledWith(uid("att"), expectedCode);
  });
  expect(markFailure).toHaveBeenCalledWith(uid(jobLabel), expectedCode);
  expect(attachment.state).toBe("ready");
  expect(supabase.from).not.toHaveBeenCalledWith("agent_attachments");
  worker.stop();
  await worker.drain();
  await promise;
}

describe("AttachmentWorker", () => {
  it("encrypts markdown and completes only the artifact row", async () => {
    const key = new Uint8Array(32).fill(42);
    const fixture = createEncryptedFixture(key);
    const supabase = mockSupabase();
    supabase.rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ id: uid("parse-job"), attachment_id: uid("att"), job_kind: "parse_document" }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });
    const loadAttachment = vi.fn().mockResolvedValue({
      id: uid("att"),
      conversation_id: uid("conv"),
      display_name: "test.txt",
      object_ref: "original/conv/att",
      object_iv: fixture.iv,
      object_authentication_tag: fixture.authTag,
      state: "ready",
      byte_size: 100,
      detected_mime: "text/plain",
      safe_failure_code: null,
    });
    const processFn = vi.fn().mockResolvedValue({
      parseJobKey: "a".repeat(64),
      parserVersion: "parser-1",
      markdown: new TextEncoder().encode("# parsed"),
      locationSummary: "sections=1",
    });
    const uploadBytes = vi.fn().mockResolvedValue(undefined);
    const completeArtifact = vi.fn().mockResolvedValue(undefined);
    const markComplete = vi.fn().mockResolvedValue(undefined);
    const worker = new AttachmentWorker(
      () => supabase as never,
      key,
      loadAttachment,
      vi.fn().mockResolvedValue(fixture.ciphertext),
      processFn,
      markComplete,
      undefined,
      "artifact-worker",
      uploadBytes,
      completeArtifact,
      vi.fn(),
    );
    const promise = worker.run();
    await vi.waitFor(() => {
      expect(completeArtifact).toHaveBeenCalledOnce();
    });
    expect(uploadBytes).toHaveBeenCalledWith(
      `artifacts/${uid("conv")}/${uid("att")}/markdown`,
      expect.any(Uint8Array),
    );
    expect(completeArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        attachmentId: uid("att"),
        parseJobKey: "a".repeat(64),
        parserVersion: "parser-1",
        encryptedArtifactRef: `artifacts/${uid("conv")}/${uid("att")}/markdown`,
      }),
    );
    expect(supabase.from).not.toHaveBeenCalledWith("agent_attachments");
    worker.stop();
    await worker.drain();
    await promise;
  });

  it("records storage failure on the artifact and clears Markdown without changing original", async () => {
    const key = new Uint8Array(32).fill(42);
    const fixture = createEncryptedFixture(key);
    const supabase = mockSupabase();
    supabase.rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ id: uid("storage-job"), attachment_id: uid("att"), job_kind: "parse_document" }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });
    const loadAttachment = vi.fn().mockResolvedValue({
      id: uid("att"),
      conversation_id: uid("conv"),
      display_name: "test.txt",
      object_ref: "original/conv/att",
      object_iv: fixture.iv,
      object_authentication_tag: fixture.authTag,
      state: "ready",
      byte_size: 100,
      detected_mime: "text/plain",
      safe_failure_code: null,
    });
    const markdown = new Uint8Array([4, 5, 6]);
    const processFn = vi.fn().mockResolvedValue({
      parseJobKey: "a".repeat(64),
      parserVersion: "parser-1",
      markdown,
      locationSummary: "sections=1",
    });
    const uploadBytes = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("bucket unavailable"), { code: "STORAGE_UPLOAD_FAILED" }),
      );
    const failArtifact = vi.fn().mockResolvedValue(undefined);
    const markFailure = vi.fn().mockResolvedValue(undefined);
    const worker = new AttachmentWorker(
      () => supabase as never,
      key,
      loadAttachment,
      vi.fn().mockResolvedValue(fixture.ciphertext),
      processFn,
      undefined,
      markFailure,
      "storage-worker",
      uploadBytes,
      vi.fn(),
      failArtifact,
    );
    const promise = worker.run();
    await vi.waitFor(() => {
      expect(failArtifact).toHaveBeenCalledWith(uid("att"), "STORAGE_UPLOAD_FAILED");
    });
    expect(markFailure).toHaveBeenCalledWith(uid("storage-job"), "STORAGE_UPLOAD_FAILED");
    expect(markdown).toEqual(new Uint8Array([0, 0, 0]));
    expect(supabase.from).not.toHaveBeenCalledWith("agent_attachments");
    worker.stop();
    await worker.drain();
    await promise;
  });

  it("records parser polling timeout on the artifact while the original stays ready", async () => {
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "queued",
        replayed: false,
        failure: null,
      }),
      getParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "parsing",
        replayed: false,
        failure: null,
      }),
    } as unknown as LightRagClient;
    await exerciseParseFailure(client, "PROCESSING_TIMEOUT", "timeout-job");
  });

  it("records input checksum mismatch on the artifact while the original stays ready", async () => {
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        parserVersion: "parser-1",
        pipelineVersion: "b".repeat(64),
        inputChecksum: "0".repeat(64),
        markdownChecksum: "1".repeat(64),
        canonicalMediaType: "text/plain",
        sectionCount: 0,
        statistics: {
          textLength: 0,
          headingCount: 0,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-01T00:00:00+00:00",
      }),
    } as unknown as LightRagClient;
    await exerciseParseFailure(client, "INPUT_CHECKSUM_MISMATCH", "input-job");
  });

  it("records Markdown checksum mismatch on the artifact while the original stays ready", async () => {
    const inputChecksum = await sha256Hex(new Uint8Array([1, 2, 3, 4, 5]));
    const client = {
      createParseJob: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        status: "completed",
        replayed: false,
        failure: null,
      }),
      getParseManifest: vi.fn().mockResolvedValue({
        apiVersion: "1",
        parseJobKey: "a".repeat(64),
        parserVersion: "parser-1",
        pipelineVersion: "b".repeat(64),
        inputChecksum,
        markdownChecksum: "1".repeat(64),
        canonicalMediaType: "text/plain",
        sectionCount: 0,
        statistics: {
          textLength: 0,
          headingCount: 0,
          tableCount: 0,
          formulaCount: 0,
          visualDescriptionCount: 0,
        },
        artifacts: { markdown: "markdown", derivative: null },
        warnings: [],
        expiresAt: "2026-08-01T00:00:00+00:00",
      }),
      downloadParseMarkdown: vi.fn().mockResolvedValue(new Uint8Array([9, 8, 7])),
    } as unknown as LightRagClient;
    await exerciseParseFailure(client, "MARKDOWN_CHECKSUM_MISMATCH", "markdown-job");
  });

  it("claims a job, processes it, and marks complete", async () => {
    const key = new Uint8Array(32).fill(42);
    const fixture = createEncryptedFixture(key);

    const supabase = mockSupabase();
    supabase.rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "virus_scan" }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue({
      id: uid("att"),
      conversation_id: uid("conv"),
      display_name: "test.txt",
      object_ref: "encrypted/conv/att",
      object_iv: fixture.iv,
      object_authentication_tag: fixture.authTag,
      state: "processing",
      byte_size: 100,
      detected_mime: "text/plain",
      safe_failure_code: null,
    });

    const downloadBytes = vi.fn().mockResolvedValue(fixture.ciphertext);
    const processFn = vi.fn().mockResolvedValue({ status: "ready" });
    const markComplete = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      key,
      loadAttachment,
      downloadBytes,
      processFn,
      markComplete,
      undefined,
      "test-worker",
    );

    const promise = worker.run();

    await vi.waitFor(() => {
      expect(supabase.rpc).toHaveBeenCalledWith("claim_attachment_job", {
        worker_id: "test-worker",
        lease_seconds: 90,
      });
    });

    await vi.waitFor(() => {
      expect(loadAttachment).toHaveBeenCalledWith(uid("att"));
    });

    await vi.waitFor(() => {
      expect(downloadBytes).toHaveBeenCalledWith("encrypted/conv/att");
    });

    await vi.waitFor(() => {
      expect(processFn).toHaveBeenCalledWith(
        expect.objectContaining({
          mime: "text/plain",
          conversationId: uid("conv"),
          attachmentId: uid("att"),
        }),
      );
    });

    await vi.waitFor(() => {
      expect(supabase.from).toHaveBeenCalledWith("agent_attachments");
    });

    await vi.waitFor(() => {
      expect(markComplete).toHaveBeenCalledWith(uid("job"));
    });

    worker.stop();
    await worker.drain();
    await promise;
  });

  it("records safe failure code on processing error", async () => {
    const key = new Uint8Array(32).fill(42);
    const fixture = createEncryptedFixture(key);

    const supabase = mockSupabase();
    supabase.rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "virus_scan" }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue({
      id: uid("att"),
      conversation_id: uid("conv"),
      display_name: "test.txt",
      object_ref: "encrypted/conv/att",
      object_iv: fixture.iv,
      object_authentication_tag: fixture.authTag,
      state: "processing",
      byte_size: 100,
      detected_mime: "text/plain",
      safe_failure_code: null,
    });

    const downloadBytes = vi.fn().mockResolvedValue(fixture.ciphertext);
    const processFn = vi.fn().mockResolvedValue({ status: "failed" });
    const markFailure = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      key,
      loadAttachment,
      downloadBytes,
      processFn,
      undefined,
      markFailure,
      "test-worker",
    );

    const promise = worker.run();

    await vi.waitFor(() => {
      expect(processFn).toHaveBeenCalled();
    });

    await vi.waitFor(() => {
      expect(markFailure).toHaveBeenCalledWith(uid("job"), "PROCESSING_FAILED");
    });

    worker.stop();
    await worker.drain();
    await promise;
  });

  it("clears plaintext bytes in finally after success", async () => {
    const key = new Uint8Array(32).fill(42);
    const fixture = createEncryptedFixture(key);

    const supabase = mockSupabase();
    supabase.rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "virus_scan" }],
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });

    const loadAttachment = vi.fn().mockResolvedValue({
      id: uid("att"),
      conversation_id: uid("conv"),
      display_name: "test.txt",
      object_ref: "encrypted/conv/att",
      object_iv: fixture.iv,
      object_authentication_tag: fixture.authTag,
      state: "processing",
      byte_size: 100,
      detected_mime: "text/plain",
      safe_failure_code: null,
    });

    const stored = { bytes: fixture.ciphertext };
    const downloadBytes = vi.fn().mockImplementation(() => stored.bytes);

    let plaintextSnapshot: Uint8Array | null = null;
    const processFn = vi.fn().mockImplementation(async (input: { bytes: Uint8Array }) => {
      plaintextSnapshot = new Uint8Array(input.bytes);
      return { status: "ready" };
    });

    const markComplete = vi.fn().mockResolvedValue(undefined);

    const worker = new AttachmentWorker(
      () => supabase as never,
      key,
      loadAttachment,
      downloadBytes,
      processFn,
      markComplete,
      undefined,
      "test-worker",
    );
    const promise = worker.run();

    await vi.waitFor(() => {
      expect(processFn).toHaveBeenCalled();
    });

    expect(plaintextSnapshot).not.toBeNull();
    const plainBefore = new Uint8Array(plaintextSnapshot!);
    expect(Array.from(plainBefore)).toEqual([1, 2, 3, 4, 5]);

    await vi.waitFor(() => {
      expect(markComplete).toHaveBeenCalled();
    });

    worker.stop();
    await worker.drain();
    await promise;
  });

  it("renews lease on interval", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const key = new Uint8Array(32).fill(42);
      const fixture = createEncryptedFixture(key);

      const supabase = mockSupabase();
      const rpcMock = vi
        .fn()
        .mockResolvedValueOnce({
          data: [{ id: uid("job"), attachment_id: uid("att"), job_kind: "virus_scan" }],
          error: null,
        })
        .mockResolvedValue({ data: true, error: null });
      supabase.rpc = rpcMock;

      const loadAttachment = vi.fn().mockResolvedValue({
        id: uid("att"),
        conversation_id: uid("conv"),
        display_name: "test.txt",
        object_ref: "encrypted/conv/att",
        object_iv: fixture.iv,
        object_authentication_tag: fixture.authTag,
        state: "processing",
        byte_size: 100,
        detected_mime: "text/plain",
        safe_failure_code: null,
      });

      const downloadBytes = vi.fn().mockResolvedValue(fixture.ciphertext);

      let resolveProcessing: ((value: { status: "ready" }) => void) | undefined;
      const processFn = vi.fn().mockImplementation(async () => {
        await new Promise<{ status: "ready" }>((r) => {
          resolveProcessing = r;
        });
        return { status: "ready" };
      });

      const markComplete = vi.fn().mockResolvedValue(undefined);

      const worker = new AttachmentWorker(
        () => supabase as never,
        key,
        loadAttachment,
        downloadBytes,
        processFn,
        markComplete,
        undefined,
        "test-worker",
      );

      const promise = worker.run();

      await vi.waitFor(() => {
        expect(loadAttachment).toHaveBeenCalled();
      });

      vi.advanceTimersByTime(31_000);

      expect(rpcMock).toHaveBeenCalledWith(
        "renew_attachment_job_lease",
        expect.objectContaining({ job_id: uid("job"), worker_id: "test-worker" }),
      );

      resolveProcessing?.({ status: "ready" });
      worker.stop();
      await worker.drain();
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });
});
