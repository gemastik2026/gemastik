import { describe, expect, it } from "vitest";
import { citizenError } from "@/lib/gov-agent/errors";

describe("citizenError", () => {
  it.each([
    ["VERSION_CONFLICT", "Percakapan berubah di tab lain. Muat ulang percakapan."],
    ["RETRIEVAL_EMPTY", "Informasi belum ditemukan pada sumber resmi yang tersedia."],
    ["OLLAMA_UNAVAILABLE", "Layanan jawaban sedang tidak tersedia. Silakan coba lagi."],
    ["STREAM_ERROR", "Koneksi terputus sebelum jawaban selesai. Silakan coba lagi."],
    ["NETWORK_ERROR", "Koneksi terputus. Periksa jaringan Anda dan coba lagi."],
    ["INVALID_REQUEST", "Permintaan tidak dapat diproses. Silakan coba lagi."],
    ["UNAUTHORIZED", "Sesi Anda tidak valid. Silakan mulai percakapan baru."],
    ["RATE_LIMITED", "Terlalu banyak permintaan. Silakan tunggu beberapa saat."],
    ["MCP_UNAVAILABLE", "Layanan pendukung sedang sibuk. Silakan coba lagi."],
    [
      "MUTATION_UNKNOWN",
      "Status pengajuan belum dapat dipastikan. Periksa kembali statusnya sebelum melakukan pengajuan lain.",
    ],
    ["SCOPE_VIOLATION", "Layanan tidak dapat diakses melalui saluran ini."],
    ["SNAPSHOT_INVALID", "Data percakapan tidak valid. Silakan mulai percakapan baru."],
    ["INTERNAL_ERROR", "Terjadi kesalahan sistem. Silakan coba lagi."],
    ["CREATE_FAILED", "Gagal memulai percakapan. Silakan coba lagi."],
    ["NO_STREAM", "Gagal menerima jawaban. Silakan coba lagi."],
  ])("maps %s to citizen-safe copy", (code, message) => {
    const result = citizenError(code);
    expect(result.message).toBe(message);
    expect(message).not.toMatch(/exception|stack|lightrag|ollama/i);
  });

  it("marks VERSION_CONFLICT as retryable with action reload", () => {
    const result = citizenError("VERSION_CONFLICT");
    expect(result.retryable).toBe(true);
    expect(result.action).toBe("reload");
  });

  it("marks MUTATION_UNKNOWN as not retryable", () => {
    const result = citizenError("MUTATION_UNKNOWN");
    expect(result.retryable).toBe(false);
  });

  it("marks STREAM_ERROR as retryable", () => {
    const result = citizenError("STREAM_ERROR");
    expect(result.retryable).toBe(true);
  });

  it("marks unknown error as retryable with generic message", () => {
    const result = citizenError("UNKNOWN_CODE_XYZ");
    expect(result.message).toBe("Terjadi kesalahan. Silakan coba lagi.");
    expect(result.retryable).toBe(true);
  });
});
