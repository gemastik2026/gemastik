import type { TurnInput } from "./contracts";

export type PendingTurn = {
  expectedVersion: number;
  idempotencyKey: string;
  input: TurnInput;
};

type CitizenErrorInfo = {
  message: string;
  retryable: boolean;
  action?: "reload" | undefined;
};

const ERROR_MAP: Record<string, CitizenErrorInfo> = {
  VERSION_CONFLICT: {
    message: "Percakapan berubah di tab lain. Muat ulang percakapan.",
    retryable: true,
    action: "reload",
  },
  RETRIEVAL_EMPTY: {
    message: "Informasi belum ditemukan pada sumber resmi yang tersedia.",
    retryable: false,
  },
  OLLAMA_UNAVAILABLE: {
    message: "Layanan jawaban sedang tidak tersedia. Silakan coba lagi.",
    retryable: true,
  },
  STREAM_ERROR: {
    message: "Koneksi terputus sebelum jawaban selesai. Silakan coba lagi.",
    retryable: true,
  },
  NETWORK_ERROR: {
    message: "Koneksi terputus. Periksa jaringan Anda dan coba lagi.",
    retryable: true,
  },
  INVALID_REQUEST: {
    message: "Permintaan tidak dapat diproses. Silakan coba lagi.",
    retryable: false,
  },
  UNAUTHORIZED: {
    message: "Sesi Anda tidak valid. Silakan mulai percakapan baru.",
    retryable: false,
  },
  RATE_LIMITED: {
    message: "Terlalu banyak permintaan. Silakan tunggu beberapa saat.",
    retryable: true,
  },
  MCP_UNAVAILABLE: {
    message: "Layanan pendukung sedang sibuk. Silakan coba lagi.",
    retryable: true,
  },
  MUTATION_UNKNOWN: {
    message:
      "Status pengajuan belum dapat dipastikan. Periksa kembali statusnya sebelum melakukan pengajuan lain.",
    retryable: false,
  },
  SCOPE_VIOLATION: {
    message: "Layanan tidak dapat diakses melalui saluran ini.",
    retryable: false,
  },
  SNAPSHOT_INVALID: {
    message: "Data percakapan tidak valid. Silakan mulai percakapan baru.",
    retryable: false,
  },
  ATTACHMENT_CONTEXT_NOT_READY: {
    message: "Lampiran masih diproses. Silakan tunggu sebentar dan coba lagi.",
    retryable: true,
  },
  INTERNAL_ERROR: {
    message: "Terjadi kesalahan sistem. Silakan coba lagi.",
    retryable: true,
  },
  CREATE_FAILED: {
    message: "Gagal memulai percakapan. Silakan coba lagi.",
    retryable: true,
  },
  NO_STREAM: {
    message: "Gagal menerima jawaban. Silakan coba lagi.",
    retryable: false,
  },
};

export function citizenError(code: string): CitizenErrorInfo {
  return (
    ERROR_MAP[code] ?? {
      message: "Terjadi kesalahan. Silakan coba lagi.",
      retryable: true,
    }
  );
}
