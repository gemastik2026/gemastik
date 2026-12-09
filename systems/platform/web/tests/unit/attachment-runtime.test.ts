import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { encryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";

const { supabase } = vi.hoisted(() => ({
  supabase: {
    from: vi.fn(),
    storage: { from: vi.fn() },
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => supabase,
}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32, 7).toString("base64"),
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    SUPABASE_SECRET_KEY: "test-secret",
  }),
}));

import {
  assertTurnAttachmentsSendable,
  readTurnAttachmentArtifacts,
  resolveConversationAttachments,
  resolveTurnAttachments,
} from "@/lib/gov-agent/attachments/runtime";

const conversationId = "00000000-0000-4000-8000-000000000001";
const attachmentId = "00000000-0000-4000-8000-000000000002";

function projectRow(row: Record<string, unknown>, columns: string): Record<string, unknown> {
  const selected = new Set(columns.split(",").map((column) => column.trim()));
  return Object.fromEntries(Object.entries(row).filter(([column]) => selected.has(column)));
}

function queryFor(rows: Array<Record<string, unknown>>) {
  let selectedColumns = "";
  const query = {
    select: vi.fn((columns: string) => {
      selectedColumns = columns;
      return query;
    }),
    eq: vi.fn(() => query),
    in: vi.fn(async () => ({
      data: rows.map((row) => projectRow(row, selectedColumns)),
      error: null,
    })),
    maybeSingle: vi.fn(async () => ({
      data: rows[0] ? projectRow(rows[0], selectedColumns) : null,
      error: null,
    })),
  };
  return query;
}

describe("resolveTurnAttachments", () => {
  it("resolves a ready native image with its conversation scope metadata", async () => {
    const attachmentRow = {
      id: attachmentId,
      conversation_id: conversationId,
      state: "ready",
      display_name: "ktm.jpg.jpeg",
      detected_mime: "image/jpeg",
      byte_size: 1234,
      checksum: "a".repeat(64),
      object_ref: `encrypted/${conversationId}/${attachmentId}`,
      object_iv: "a".repeat(24),
      object_authentication_tag: "b".repeat(32),
      safe_failure_code: null,
    };
    const conversationQuery = queryFor([{ id: conversationId }]);
    const attachmentQuery = queryFor([attachmentRow]);
    const artifactQuery = queryFor([]);
    supabase.from.mockImplementation((table: string) => {
      if (table === "agent_conversations") return conversationQuery;
      if (table === "agent_attachments") return attachmentQuery;
      if (table === "agent_attachment_artifacts") return artifactQuery;
      throw new Error(`unexpected table: ${table}`);
    });

    await expect(
      resolveTurnAttachments({
        conversationId,
        bindingHash: "binding-hash",
        attachmentIds: [attachmentId],
      }),
    ).resolves.toEqual([
      {
        id: attachmentId,
        displayName: "ktm.jpg.jpeg",
        detectedMime: "image/jpeg",
        byteSize: 1234,
        checksum: "a".repeat(64),
        transportReady: true,
        contextKind: "native_image",
        contextState: "ready",
        contextFailureCode: null,
      },
    ]);
  });

  it("resolves the active conversation catalog without exposing expired files", async () => {
    const ids = [
      "00000000-0000-4000-8000-000000000010",
      "00000000-0000-4000-8000-000000000011",
      "00000000-0000-4000-8000-000000000012",
      "00000000-0000-4000-8000-000000000013",
      "00000000-0000-4000-8000-000000000014",
    ];
    const base = (id: string, mime: string, expiresAt = "2099-01-01T00:00:00.000Z") => ({
      id,
      conversation_id: conversationId,
      state: "ready",
      display_name: `${id}.file`,
      detected_mime: mime,
      byte_size: 100,
      checksum: "a".repeat(64),
      object_ref: `encrypted/${conversationId}/${id}`,
      object_iv: "a".repeat(24),
      object_authentication_tag: "b".repeat(32),
      safe_failure_code: null,
      expires_at: expiresAt,
    });
    const attachmentRows = [
      base(ids[0], "image/png"),
      base(ids[1], "application/octet-stream"),
      base(ids[2], "application/pdf"),
      base(ids[3], "text/plain"),
      base(ids[4], "application/pdf", "2020-01-01T00:00:00.000Z"),
    ];
    const artifactRows = [
      { attachment_id: ids[2], processing_state: "pending", safe_failure_code: null },
      { attachment_id: ids[3], processing_state: "failed", safe_failure_code: "MINERU_FAILED" },
    ];
    const conversationQuery = queryFor([{ id: conversationId }]);
    const attachmentQuery = queryFor(attachmentRows);
    const artifactQuery = queryFor(artifactRows);
    supabase.from.mockImplementation((table: string) => {
      if (table === "agent_conversations") return conversationQuery;
      if (table === "agent_attachments") return attachmentQuery;
      if (table === "agent_attachment_artifacts") return artifactQuery;
      throw new Error(`unexpected table: ${table}`);
    });

    await expect(
      resolveConversationAttachments({
        conversationId,
        bindingHash: "binding-hash",
      }),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ids[0], contextKind: "native_image", contextState: "ready" }),
        expect.objectContaining({
          id: ids[1],
          contextKind: "unavailable",
          contextState: "unavailable",
        }),
        expect.objectContaining({ id: ids[2], contextKind: "document", contextState: "pending" }),
        expect.objectContaining({ id: ids[3], contextKind: "document", contextState: "failed" }),
      ]),
    );
  });

  it("orders the active conversation attachment catalog newest first", async () => {
    const olderId = "00000000-0000-4000-8000-000000000020";
    const newerId = "00000000-0000-4000-8000-000000000021";
    const base = (id: string, createdAt: string) => ({
      id,
      conversation_id: conversationId,
      state: "ready",
      display_name: `${id}.png`,
      detected_mime: "image/png",
      byte_size: 100,
      checksum: "a".repeat(64),
      object_ref: `encrypted/${conversationId}/${id}`,
      object_iv: "a".repeat(24),
      object_authentication_tag: "b".repeat(32),
      safe_failure_code: null,
      expires_at: "2099-01-01T00:00:00.000Z",
      created_at: createdAt,
    });
    const conversationQuery = queryFor([{ id: conversationId }]);
    const attachmentQuery = queryFor([
      base(olderId, "2026-08-08T10:00:00.000Z"),
      base(newerId, "2026-08-09T10:00:00.000Z"),
    ]);
    const artifactQuery = queryFor([]);
    supabase.from.mockImplementation((table: string) => {
      if (table === "agent_conversations") return conversationQuery;
      if (table === "agent_attachments") return attachmentQuery;
      if (table === "agent_attachment_artifacts") return artifactQuery;
      throw new Error(`unexpected table: ${table}`);
    });

    const result = await resolveConversationAttachments({
      conversationId,
      bindingHash: "binding-hash",
    });
    expect(result.map((attachment) => attachment.id)).toEqual([newerId, olderId]);
    expect(result[0]?.createdAt).toBe("2026-08-09T10:00:00.000Z");
  });

  it("blocks only parseable document contexts while MinerU is pending", () => {
    const makeAttachment = (
      contextKind: "native_image" | "document" | "unavailable",
      contextState: "pending" | "ready" | "failed" | "unavailable",
    ) => ({
      id: attachmentId,
      displayName: "file",
      detectedMime: "application/pdf",
      byteSize: 10,
      checksum: "a".repeat(64),
      transportReady: true as const,
      contextKind,
      contextState,
      contextFailureCode: null,
    });

    expect(() => {
      assertTurnAttachmentsSendable([makeAttachment("document", "pending")]);
    }).toThrow("ATTACHMENT_CONTEXT_NOT_READY");
    expect(() => {
      assertTurnAttachmentsSendable([
        makeAttachment("document", "ready"),
        makeAttachment("document", "failed"),
        makeAttachment("unavailable", "unavailable"),
        makeAttachment("native_image", "ready"),
      ]);
    }).not.toThrow();
  });

  it("reads a historic native image into bounded tool image output", async () => {
    const historicId = "00000000-0000-4000-8000-000000000015";
    const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10]);
    const key = new Uint8Array(Buffer.alloc(32, 7));
    const encrypted = encryptAttachmentObject(imageBytes, key, {
      conversationId,
      attachmentId: historicId,
      purpose: "original",
    });
    const row = {
      id: historicId,
      conversation_id: conversationId,
      detected_mime: "image/png",
      byte_size: imageBytes.byteLength,
      checksum: createHash("sha256").update(imageBytes).digest("hex"),
      object_ref: `encrypted/${conversationId}/${historicId}`,
      object_iv: Buffer.from(encrypted.iv).toString("hex"),
      object_authentication_tag: Buffer.from(encrypted.authenticationTag).toString("hex"),
    };
    const attachmentQuery = queryFor([row]);
    const artifactQuery = queryFor([]);
    supabase.from.mockImplementation((table: string) => {
      if (table === "agent_attachments") return attachmentQuery;
      if (table === "agent_attachment_artifacts") return artifactQuery;
      throw new Error(`unexpected table: ${table}`);
    });
    supabase.storage.from.mockReturnValue({
      download: vi.fn().mockResolvedValue({
        data: new Blob([Buffer.from(encrypted.ciphertext)]),
        error: null,
      }),
    });

    const result = await readTurnAttachmentArtifacts({
      conversationId,
      attachmentIds: [historicId],
      attachments: [
        {
          id: historicId,
          displayName: "foto-lama.png",
          detectedMime: "image/png",
          byteSize: imageBytes.byteLength,
          checksum: row.checksum,
          transportReady: true,
          contextKind: "native_image",
          contextState: "ready",
          contextFailureCode: null,
        },
      ],
    });

    expect(result.images).toEqual([
      {
        attachmentId: historicId,
        dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
        mimeType: "image/png",
      },
    ]);
  });
});
