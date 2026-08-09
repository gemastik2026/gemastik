import { describe, expect, it, vi } from "vitest";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { encryptAttachmentObject } from "@/lib/gov-agent/attachments/crypto";

const key = new Uint8Array(32).fill(7);
const imageFixture = new Uint8Array([137, 80, 78, 71]);
const largeImageFixture = new Uint8Array(11 * 1024 * 1024);
const pdfFixture = new Uint8Array([37, 80, 68, 70]);
const convId = "00000000-0000-4000-8000-000000000010";

type ModelContent = { type: string; image?: string; text?: string };

function modelContent(input: unknown): ModelContent[] {
  if (!input || typeof input !== "object" || !("content" in input)) return [];
  const content = (input as { content?: unknown }).content;
  return Array.isArray(content) ? content as ModelContent[] : [];
}

function encryptedAttachment(bytes: Uint8Array, id: string) {
  const e = encryptAttachmentObject(bytes, key, {
    conversationId: convId,
    attachmentId: id,
    purpose: "original",
  });
  return {
    id,
    conversation_id: convId,
    detected_mime: bytes === imageFixture || bytes === largeImageFixture ? "image/png" : "application/pdf",
    byte_size: bytes.byteLength,
    checksum: createHash("sha256").update(bytes).digest("hex"),
    object_ref: `encrypted/${convId}/${id}`,
    object_iv: Buffer.from(e.iv).toString("hex"),
    object_authentication_tag: Buffer.from(e.authenticationTag).toString("hex"),
    ciphertext: e.ciphertext,
  };
}

const enc1 = encryptedAttachment(imageFixture, "00000000-0000-4000-8000-000000000001");
const enc2 = encryptedAttachment(imageFixture, "00000000-0000-4000-8000-000000000002");
const enc3 = encryptedAttachment(imageFixture, "00000000-0000-4000-8000-000000000003");
const enc4 = encryptedAttachment(imageFixture, "00000000-0000-4000-8000-000000000004");
const enc5 = encryptedAttachment(imageFixture, "00000000-0000-4000-8000-000000000005");
const encPdf = encryptedAttachment(pdfFixture, "00000000-0000-4000-8000-000000000006");
const encLarge = encryptedAttachment(largeImageFixture, "00000000-0000-4000-8000-000000000007");

const allRows = [enc1, enc2, enc3, enc4, enc5, encPdf, encLarge];

function mockSupabase() {
  const storageCalls: Array<{ ref: string; data: Uint8Array }> = [];
  const from = vi.fn().mockReturnValue({
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockImplementation((_col: string, ids: string[]) => {
      const rows = allRows.filter((r) => ids.includes(r.id));
      return Promise.resolve({ data: rows.length ? rows : null, error: rows.length ? null : new Error("not found") });
    }),
  });
  const storageFrom = vi.fn().mockReturnValue({
    download: vi.fn().mockImplementation(async (ref: string) => {
      const match = allRows.find((r) => r.object_ref === ref);
      if (!match) return { data: null, error: new Error("not found") };
      storageCalls.push({ ref, data: match.ciphertext });
      return { data: new Blob([Buffer.from(match.ciphertext as Uint8Array)]), error: null };
    }),
  });
  return { from, storageFrom, storageCalls };
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => {
    const m = mockSupabase();
    return {
      from: m.from,
      storage: { from: m.storageFrom },
    };
  },
}));
vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    GOV_AGENT_ATTACHMENT_KEY: Buffer.from(key).toString("base64"),
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost",
    SUPABASE_SECRET_KEY: "secret",
  }),
}));

import type { TurnAttachment } from "@/lib/gov-agent/attachments/runtime";
import {
  buildTurnModelInput,
  readTurnAttachmentArtifacts,
} from "@/lib/gov-agent/attachments/runtime";

function makeImage(id: string, overrides: Partial<TurnAttachment> = {}): TurnAttachment {
  return {
    id,
    displayName: overrides.displayName ?? `foto-${id.slice(0, 4)}.png`,
    detectedMime: overrides.detectedMime ?? "image/png",
    byteSize: overrides.byteSize ?? imageFixture.byteLength,
    checksum: overrides.checksum ?? createHash("sha256").update(imageFixture).digest("hex"),
    transportReady: overrides.transportReady ?? true,
    contextKind: overrides.contextKind ?? "native_image",
    contextState: overrides.contextState ?? "ready",
    contextFailureCode: overrides.contextFailureCode ?? null,
  };
}

function makeDoc(id: string, overrides: Partial<TurnAttachment> = {}): TurnAttachment {
  return {
    id,
    displayName: `dokumen-${id.slice(0, 4)}.pdf`,
    detectedMime: "application/pdf",
    byteSize: pdfFixture.byteLength,
    checksum: createHash("sha256").update(pdfFixture).digest("hex"),
    transportReady: true,
    contextKind: "document",
    contextState: "ready",
    contextFailureCode: null,
    ...overrides,
  };
}

describe("buildTurnModelInput", () => {
  it("keeps an operational identity image metadata-only until the agent chooses to read it", async () => {
    const identityImage = makeImage(enc1.id, { displayName: "KTP.png" });
    const result = await buildTurnModelInput({
      text: "Gunakan dokumen ini sebagai KTP untuk pengajuan saya.",
      conversationId: convId,
      attachments: [identityImage],
      availableAttachments: [identityImage],
      currentTurnAttachmentIds: [identityImage.id],
    });

    const content = modelContent(result.input[0]);
    expect(content.some((entry) => entry.type === "input_image")).toBe(false);
    expect(content.find((entry) => entry.type === "input_text")?.text).toContain("KTP.png");
    result.cleanup();
  });

  it("delimits trusted metadata without eagerly loading native image content", async () => {
    const result = await buildTurnModelInput({
      text: "Tolong jelaskan gambar ini.",
      conversationId: convId,
      attachments: [makeImage(enc1.id)],
    });

    const content = modelContent(result.input[0]);
    expect(content).toHaveLength(1);
    expect(content[0]).toMatchObject({
      type: "input_text",
      text: expect.stringContaining("<trusted_attachment_manifest>"),
    });
    expect(content[0]?.text).toContain("image/png");
    result.cleanup();
  });

  it("keeps a generic image question intact for agentic reader-tool selection", async () => {
    const result = await buildTurnModelInput({
      text: "bisakah anda baca gambar ini?",
      conversationId: convId,
      attachments: [makeImage(enc1.id)],
    });

    const textContent = modelContent(result.input[0]).find(
      (content: ModelContent) => content.type === "input_text",
    );
    expect(textContent.text).toContain("bisakah anda baca gambar ini?");
    expect(textContent.text).not.toContain("<visual_task>");
    expect(textContent.text).toContain(enc1.id);
    result.cleanup();
  });

  it("exposes all safe image metadata without loading image bytes", async () => {
    const result = await buildTurnModelInput({
      text: "Lihat banyak gambar.",
      conversationId: convId,
      attachments: [
        makeImage(enc1.id),
        makeImage(enc2.id),
        makeImage(enc3.id),
        makeImage(enc4.id),
        makeImage(enc5.id),
      ],
    });

    const content = modelContent(result.input[0]);
    expect(content.filter((entry) => entry.type === "input_image")).toHaveLength(0);
    const text = content.find((entry) => entry.type === "input_text")?.text;
    for (const id of [enc1.id, enc2.id, enc3.id, enc4.id, enc5.id]) {
      expect(text).toContain(id);
    }
    result.cleanup();
  });

  it("keeps oversized images metadata-only in the initial model input", async () => {
    const result = await buildTurnModelInput({
      text: "Gambar besar.",
      conversationId: convId,
      attachments: [
        makeImage(encLarge.id, { byteSize: largeImageFixture.byteLength }),
      ],
    });

    const hasImage = modelContent(result.input[0]).some(
      (c: ModelContent) => c.type === "input_image",
    );
    expect(hasImage).toBe(false);
    expect(modelContent(result.input[0])[0]?.text).toContain(encLarge.id);
    result.cleanup();
  });

  it("documents not in NATIVE_IMAGE_MIMES remain metadata-only", async () => {
    const result = await buildTurnModelInput({
      text: "Baca PDF ini.",
      conversationId: convId,
      attachments: [makeDoc(encPdf.id)],
    });

    const hasImage = modelContent(result.input[0]).some(
      (c: ModelContent) => c.type === "input_image",
    );
    expect(hasImage).toBe(false);
    const textContent = modelContent(result.input[0]).find(
      (c: ModelContent) => c.type === "input_text",
    );
    expect(textContent.text).toContain("application/pdf");
    result.cleanup();
  });

  it("adds safe readability and MCP routing policy for terminal unreadable attachments", async () => {
    const failed = makeDoc("00000000-0000-4000-8000-000000000020", {
      contextState: "failed",
      contextFailureCode: "MINERU_FAILED",
    });
    const unavailable = makeDoc("00000000-0000-4000-8000-000000000021", {
      displayName: "arsip.zip",
      detectedMime: "application/zip",
      contextKind: "unavailable",
      contextState: "unavailable",
      contextFailureCode: "UNSUPPORTED_MIME",
    });
    const result = await buildTurnModelInput({
      text: "Tolong baca kedua file ini.",
      conversationId: convId,
      attachments: [failed, unavailable],
    });
    const textContent = modelContent(result.input[0]).find(
      (content: ModelContent) => content.type === "input_text",
    );

    expect(textContent.text).toContain("<attachment_readability_policy>");
    expect(textContent.text).toContain("Maaf, saya tidak bisa membaca file format tersebut.");
    expect(textContent.text).toContain("prepare_mcp_attachments");
    expect(textContent.text).toContain(failed.displayName);
    expect(textContent.text).toContain(unavailable.displayName);
    expect(textContent.text).toContain("failed");
    expect(textContent.text).toContain("unavailable");
    expect(textContent.text).not.toContain("MINERU_FAILED");
    expect(textContent.text).not.toContain("UNSUPPORTED_MIME");
    expect(textContent.text).not.toContain("encrypted/");
    expect(textContent.text).not.toContain("object_ref");
    expect(textContent.text).not.toContain("checksum");
    result.cleanup();
  });

  it("uses server-detected MIME in metadata without creating a data URL", async () => {
    const result = await buildTurnModelInput({
      text: "Lihat gambar.",
      conversationId: convId,
      attachments: [makeImage(enc1.id)],
    });

    const content = modelContent(result.input[0]);
    expect(content.find((entry) => entry.type === "input_text")?.text).toContain("image/png");
    expect(content.some((entry) => entry.image?.startsWith("data:"))).toBe(false);
    result.cleanup();
  });

  it("rejects cross-conversation attachment IDs at the explicit read boundary", async () => {
    await expect(
      readTurnAttachmentArtifacts({
        conversationId: "00000000-0000-4000-8000-999999999999",
        attachmentIds: [enc1.id],
        attachments: [makeImage(enc1.id)],
      }),
    ).rejects.toMatchObject({ code: "ATTACHMENT_INTEGRITY_FAILED" });
  });

  it("rejects checksum mismatch at the explicit read boundary", async () => {
    await expect(
      readTurnAttachmentArtifacts({
        conversationId: convId,
        attachmentIds: [enc1.id],
        attachments: [makeImage(enc1.id, { checksum: "a".repeat(64) })],
      }),
    ).rejects.toMatchObject({ code: "ATTACHMENT_INTEGRITY_FAILED" });
  });

  it("rejects byte-size mismatch at the explicit read boundary", async () => {
    await expect(
      readTurnAttachmentArtifacts({
        conversationId: convId,
        attachmentIds: [enc1.id],
        attachments: [makeImage(enc1.id, { byteSize: 99999 })],
      }),
    ).rejects.toMatchObject({ code: "ATTACHMENT_INTEGRITY_FAILED" });
  });

  it("cleanup remains idempotent for metadata-only input", async () => {
    const result = await buildTurnModelInput({
      text: "Lihat.",
      conversationId: convId,
      attachments: [makeImage(enc1.id)],
    });
    result.cleanup();
    result.cleanup();

    expect(modelContent(result.input[0])).toHaveLength(1);
    expect(modelContent(result.input[0]).some((entry) => entry.type === "input_image")).toBe(false);
  });

  it("manifest contains only safe metadata fields", async () => {
    const result = await buildTurnModelInput({
      text: "Lihat.",
      conversationId: convId,
      attachments: [makeImage(enc1.id), makeDoc(encPdf.id)],
    });

    const textContent = modelContent(result.input[0]).find(
      (c: ModelContent) => c.type === "input_text",
    );
    expect(textContent.text).toContain("<trusted_attachment_manifest>");
    expect(textContent.text).not.toContain("object_ref");
    expect(textContent.text).not.toContain("object_iv");
    expect(textContent.text).not.toContain("checksum");
    const manifest = JSON.parse(
      textContent.text.match(/\[([\s\S]*?)\]/)?.[0] ?? "[]",
    );
    for (const entry of manifest) {
      expect(entry).toHaveProperty("id");
      expect(entry).toHaveProperty("displayName");
      expect(entry).toHaveProperty("detectedMime");
      expect(entry).toHaveProperty("byteSize");
      expect(entry).toHaveProperty("contextState");
      expect(entry).toHaveProperty("transportReady");
      expect(entry).not.toHaveProperty("checksum");
      expect(entry).not.toHaveProperty("objectRef");
    }
    result.cleanup();
  });

  it("includes prior conversation attachments in the trusted manifest without loading them", async () => {
    const prior = makeDoc("00000000-0000-4000-8000-000000000099");
    const result = await buildTurnModelInput({
      text: "Tolong lanjutkan pembahasan file sebelumnya.",
      conversationId: convId,
      attachments: [],
      availableAttachments: [prior],
    });

    const textContent = modelContent(result.input[0]).find(
      (content: ModelContent) => content.type === "input_text",
    );
    expect(textContent.text).toContain(prior.displayName);
    expect(textContent.text).toContain(prior.contextState);
    expect(textContent.text).not.toContain(prior.checksum);
    expect(textContent.text).not.toContain("encrypted/");
    expect(textContent.text).not.toContain("artifact");
    result.cleanup();
  });

  it("marks current-turn attachments and the newest ready default for model routing", async () => {
    const older = {
      ...makeDoc("00000000-0000-4000-8000-000000000101"),
      createdAt: "2026-08-08T10:00:00.000Z",
    };
    const newest = {
      ...makeDoc("00000000-0000-4000-8000-000000000102"),
      displayName: "75 SI408 – Software Testing (1).pdf",
      createdAt: "2026-08-09T10:00:00.000Z",
    };
    const result = await buildTurnModelInput({
      text: "siapa penanggung jawab mata kuliah ini",
      conversationId: convId,
      attachments: [newest],
      availableAttachments: [newest, older],
      currentTurnAttachmentIds: [newest.id],
    });

    const textContent = modelContent(result.input[0]).find(
      (content: ModelContent) => content.type === "input_text",
    );
    expect(textContent.text).toContain("<attachment_routing_context>");
    expect(textContent.text).toContain("PRIORITY: read_turn_attachments");
    expect(textContent.text).toContain("JANGAN panggil knowledge_search");
    expect(textContent.text).toContain(`\"current_turn_attachment_ids\":[\"${newest.id}\"]`);
    expect(textContent.text).toContain(`\"default_attachment_id\":\"${newest.id}\"`);
    expect(textContent.text.indexOf(newest.displayName)).toBeLessThan(
      textContent.text.indexOf(older.displayName),
    );
    expect(textContent.text).not.toContain("encrypted/");
    result.cleanup();
  });

  it("text-only with no attachments still produces valid trusted prompt", async () => {
    const result = await buildTurnModelInput({
      text: "Halo.",
      conversationId: convId,
      attachments: [],
    });

    const textContent = modelContent(result.input[0]).find(
      (c: ModelContent) => c.type === "input_text",
    );
    expect(textContent.text).toContain("<trusted_attachment_manifest>");
    expect(textContent.text).toContain("<citizen_message>");
    expect(textContent.text).toContain("Halo.");
    result.cleanup();
  });
});
