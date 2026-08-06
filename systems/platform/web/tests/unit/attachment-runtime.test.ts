import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";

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

import { resolveTurnAttachments } from "@/lib/gov-agent/attachments/runtime";

const conversationId = "00000000-0000-4000-8000-000000000001";
const attachmentId = "00000000-0000-4000-8000-000000000002";

function projectRow(row: Record<string, unknown>, columns: string): Record<string, unknown> {
  const selected = new Set(columns.split(",").map((column) => column.trim()));
  return Object.fromEntries(
    Object.entries(row).filter(([column]) => selected.has(column)),
  );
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

    await expect(resolveTurnAttachments({
      conversationId,
      bindingHash: "binding-hash",
      attachmentIds: [attachmentId],
    })).resolves.toEqual([{
      id: attachmentId,
      displayName: "ktm.jpg.jpeg",
      detectedMime: "image/jpeg",
      byteSize: 1234,
      checksum: "a".repeat(64),
      transportReady: true,
      contextKind: "native_image",
      contextState: "ready",
      contextFailureCode: null,
    }]);
  });
});
