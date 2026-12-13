import type { UserEntity } from "../users/user.entity";
import type {
  InformationRequestDocumentEntity,
  InformationRequestEntity,
} from "../information-requests/information-request.entity";
import type { ObjectionDocumentEntity, ObjectionEntity } from "../objections/objection.entity";

export type ValidationResult = {
  valid: boolean;
  missing_fields: string[];
  issues: string[];
};

export function toUserRead(user: UserEntity) {
  return { id: user.id, username: user.username };
}

export function toSubmissionRead(request: InformationRequestEntity) {
  return {
    id: request.id,
    ticket_number: request.ticket_number,
    status: request.status,
    created_at: request.created_at,
  };
}

export function toObjectionSubmissionRead(objection: ObjectionEntity) {
  return {
    id: objection.id,
    ticket_number: objection.ticket_number,
    status: objection.status,
    created_at: objection.created_at,
  };
}

export function toPublicFileRead(file: InformationRequestDocumentEntity) {
  return {
    id: file.id,
    nama_file_asli: file.nama_file_asli,
    tipe_mime: file.tipe_mime,
    ukuran_file: Number(file.ukuran_file),
  };
}

export function findResultFile(
  request: InformationRequestEntity,
): InformationRequestDocumentEntity | null {
  if (request.status !== "approved") return null;
  const files = request.berkas as InformationRequestDocumentEntity[] | undefined;
  return files?.find((file) => file.jenis_berkas === "result") ?? null;
}

export function toPublicStatusRead(request: InformationRequestEntity) {
  const result = findResultFile(request);
  return {
    ticket_number: request.ticket_number,
    rincian_informasi: request.rincian_informasi,
    status: request.status,
    created_at: request.created_at,
    first_responded_at: request.first_responded_at,
    processed_at: request.processed_at,
    admin_response: request.admin_response,
    rejection_reason: request.rejection_reason,
    result_file: result ? toPublicFileRead(result) : null,
  };
}

export function toAdminRequestSummary(request: InformationRequestEntity) {
  return {
    id: request.id,
    ticket_number: request.ticket_number,
    nama_lengkap: request.nama_lengkap,
    rincian_informasi: request.rincian_informasi,
    status: request.status,
    created_at: request.created_at,
    first_responded_at: request.first_responded_at,
    processed_at: request.processed_at,
  };
}

export function toAdminFileRead(file: InformationRequestDocumentEntity) {
  return {
    id: file.id,
    jenis_berkas: file.jenis_berkas,
    nama_file_asli: file.nama_file_asli,
    tipe_mime: file.tipe_mime,
    ukuran_file: Number(file.ukuran_file),
    uploaded_at: file.uploaded_at,
  };
}

export function toAdminRequestDetail(request: InformationRequestEntity) {
  return {
    id: request.id,
    ticket_number: request.ticket_number,
    nama_lengkap: request.nama_lengkap,
    nik: request.nik,
    alamat: request.alamat,
    pekerjaan: request.pekerjaan,
    no_telpon: request.no_telpon,
    email: request.email,
    rincian_informasi: request.rincian_informasi,
    tujuan_penggunaan: request.tujuan_penggunaan,
    cara_memperoleh: request.cara_memperoleh,
    cara_mendapatkan_salinan: request.cara_mendapatkan_salinan,
    status: request.status,
    admin_response: request.admin_response,
    rejection_reason: request.rejection_reason,
    first_responded_at: request.first_responded_at,
    first_responded_by_user_id: request.first_responded_by_user_id,
    processed_at: request.processed_at,
    processed_by_user_id: request.processed_by_user_id,
    created_at: request.created_at,
    updated_at: request.updated_at,
    berkas: ((request.berkas as InformationRequestDocumentEntity[] | undefined) ?? []).map(
      toAdminFileRead,
    ),
  };
}

export function toObjectionSummary(objection: ObjectionEntity) {
  return {
    id: objection.id,
    ticket_number: objection.ticket_number,
    nomor_permohonan: objection.nomor_permohonan,
    nama_lengkap: objection.nama_lengkap,
    jenis_keberatan: objection.jenis_keberatan,
    status: objection.status,
    created_at: objection.created_at,
    first_responded_at: objection.first_responded_at,
    processed_at: objection.processed_at,
  };
}

export function toObjectionFileRead(file: ObjectionDocumentEntity) {
  return {
    id: file.id,
    jenis_berkas: file.jenis_berkas,
    nama_file_asli: file.nama_file_asli,
    tipe_mime: file.tipe_mime,
    ukuran_file: Number(file.ukuran_file),
    uploaded_at: file.uploaded_at,
  };
}

export function toObjectionDetail(objection: ObjectionEntity) {
  const files = ((objection.berkas_items as ObjectionDocumentEntity[] | undefined) ?? [])
    .slice()
    .sort((left, right) => {
      const order: Record<string, number> = { ktp: 0, dokumen_pendukung: 1 };
      return (order[left.jenis_berkas] ?? 99) - (order[right.jenis_berkas] ?? 99);
    });
  const legacy = objection.berkas;
  return {
    id: objection.id,
    ticket_number: objection.ticket_number,
    permohonan_id: objection.permohonan_id,
    nomor_permohonan: objection.nomor_permohonan,
    nama_lengkap: objection.nama_lengkap,
    alamat: objection.alamat,
    no_telpon: objection.no_telpon,
    email: objection.email,
    jenis_keberatan: objection.jenis_keberatan,
    alasan_keberatan: objection.alasan_keberatan,
    kasus_posisi: objection.kasus_posisi,
    pernyataan_disetujui: objection.pernyataan_disetujui,
    status: objection.status,
    admin_response: objection.admin_response,
    first_responded_at: objection.first_responded_at,
    first_responded_by_user_id: objection.first_responded_by_user_id,
    processed_at: objection.processed_at,
    processed_by_user_id: objection.processed_by_user_id,
    created_at: objection.created_at,
    updated_at: objection.updated_at,
    berkas: legacy ? toObjectionFileRead(legacy) : null,
    berkas_items: files.map(toObjectionFileRead),
  };
}

export function toPublicArchiveItem(request: InformationRequestEntity) {
  return {
    id: request.id,
    ticket_number: request.ticket_number,
    rincian_informasi: request.rincian_informasi,
    status: request.status,
    created_at: request.created_at,
    processed_at: request.processed_at,
  };
}
