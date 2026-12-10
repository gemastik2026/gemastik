export class PpidHttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(typeof detail === "string" ? detail : "PPID request failed");
    this.name = "PpidHttpError";
  }
}

export function notFound(detail = "Data yang diminta tidak ditemukan"): PpidHttpError {
  return new PpidHttpError(404, detail);
}

export function conflict(detail = "Konflik data"): PpidHttpError {
  return new PpidHttpError(409, detail);
}

export function badRequest(detail = "Permintaan tidak valid"): PpidHttpError {
  return new PpidHttpError(400, detail);
}

export function unprocessable(detail: unknown = "Permintaan tidak valid"): PpidHttpError {
  return new PpidHttpError(422, detail);
}

export function forbidden(detail = "Akses ditolak"): PpidHttpError {
  return new PpidHttpError(403, detail);
}

export function unauthorized(detail = "Sesi tidak valid atau telah berakhir"): PpidHttpError {
  return new PpidHttpError(401, detail);
}

export function tooLarge(detail = "Ukuran berkas melebihi batas"): PpidHttpError {
  return new PpidHttpError(413, detail);
}

export function internal(detail = "Terjadi kesalahan pada layanan"): PpidHttpError {
  return new PpidHttpError(500, detail);
}
