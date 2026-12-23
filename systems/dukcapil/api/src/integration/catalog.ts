interface ServiceField {
  key: string;
  label: string;
  type: string;
  required: boolean;
  pattern?: string | undefined;
  options?: string[] | undefined;
}

interface ServiceDocumentPolicy {
  field_key: string;
  label: string;
  required: boolean;
  mime_types: string[];
  max_bytes: number;
}

export interface ServiceDefinition {
  code: string;
  name: string;
  description: string;
  fields: ServiceField[];
  documents: ServiceDocumentPolicy[];
}

interface DraftDocument {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  data?: string | null | undefined;
  sha256?: string | null | undefined;
}

export interface DraftPayload {
  payload: Record<string, unknown>;
  documents: DraftDocument[];
}

export interface DraftValidation {
  valid: boolean;
  missing_fields: string[];
  missing_documents: string[];
  issues: string[];
}

const ALLOWED_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const MAX_BYTES = 5_242_880;

export const SERVICE_CATALOG: ServiceDefinition[] = [
  {
    code: "birth_certificate",
    name: "Pengurusan Akta Kelahiran",
    description: "Penerbitan dokumen akta kelahiran bagi penduduk Bojonegoro.",
    fields: [
      { key: "full_name", label: "Nama lengkap", type: "text", required: true },
      {
        key: "nik",
        label: "NIK",
        type: "text",
        required: true,
        pattern: "^[0-9]{16}$",
      },
      {
        key: "birth_date",
        label: "Tanggal lahir",
        type: "date",
        required: true,
      },
      {
        key: "birth_place",
        label: "Tempat lahir",
        type: "text",
        required: true,
      },
      { key: "father_name", label: "Nama ayah", type: "text", required: true },
      { key: "mother_name", label: "Nama ibu", type: "text", required: true },
    ],
    documents: [
      {
        field_key: "birth_statement",
        label: "Surat keterangan lahir",
        required: true,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
      {
        field_key: "family_card",
        label: "Kartu keluarga",
        required: true,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
      {
        field_key: "parent_id",
        label: "Identitas orang tua",
        required: true,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
    ],
  },
  {
    code: "e_ktp",
    name: "KTP Elektronik",
    description: "Pengajuan KTP elektronik baru, penggantian, atau perubahan data.",
    fields: [
      { key: "full_name", label: "Nama lengkap", type: "text", required: true },
      {
        key: "nik",
        label: "NIK",
        type: "text",
        required: true,
        pattern: "^[0-9]{16}$",
      },
      {
        key: "family_card_number",
        label: "Nomor kartu keluarga",
        type: "text",
        required: true,
        pattern: "^[0-9]{16}$",
      },
      { key: "address", label: "Alamat", type: "textarea", required: true },
      {
        key: "reason",
        label: "Keperluan",
        type: "select",
        required: true,
        options: ["new", "lost", "change_data"],
      },
    ],
    documents: [
      {
        field_key: "family_card",
        label: "Kartu keluarga",
        required: true,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
      {
        field_key: "supporting_letter",
        label: "Surat pendukung",
        required: false,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
    ],
  },
  {
    code: "migration",
    name: "Pindah Datang atau Pindah Keluar",
    description: "Pengajuan perpindahan domisili antarkabupaten.",
    fields: [
      { key: "full_name", label: "Nama lengkap", type: "text", required: true },
      {
        key: "nik",
        label: "NIK",
        type: "text",
        required: true,
        pattern: "^[0-9]{16}$",
      },
      {
        key: "current_address",
        label: "Alamat asal",
        type: "textarea",
        required: true,
      },
      {
        key: "destination_address",
        label: "Alamat tujuan",
        type: "textarea",
        required: true,
      },
      {
        key: "reason",
        label: "Alasan pindah",
        type: "textarea",
        required: true,
      },
    ],
    documents: [
      {
        field_key: "family_card",
        label: "Kartu keluarga",
        required: true,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
      {
        field_key: "moving_letter",
        label: "Surat keterangan pindah",
        required: true,
        mime_types: ALLOWED_MIME_TYPES,
        max_bytes: MAX_BYTES,
      },
    ],
  },
];

export function serviceDefinition(serviceCode: string): ServiceDefinition | undefined {
  return SERVICE_CATALOG.find((service) => service.code === serviceCode);
}

export function catalogSummary(): Array<Omit<ServiceDefinition, "fields" | "documents">> {
  return SERVICE_CATALOG.map(({ code, name, description }) => ({
    code,
    name,
    description,
  }));
}

export function validateDraft(serviceCode: string, draft: DraftPayload): DraftValidation {
  const service = serviceDefinition(serviceCode);
  if (!service) {
    return {
      valid: false,
      missing_fields: [],
      missing_documents: [],
      issues: ["Layanan tidak ditemukan"],
    };
  }

  const missingFields: string[] = [];
  const missingDocuments: string[] = [];
  const issues: string[] = [];
  for (const field of service.fields) {
    const value = draft.payload[field.key];
    if (
      field.required &&
      (value === undefined || value === null || (typeof value === "string" && !value.trim()))
    ) {
      missingFields.push(field.key);
      continue;
    }
    if (value !== undefined && value !== null && typeof value !== "string") {
      issues.push(`${field.key}: nilai harus berupa teks`);
    }
    if (typeof value === "string" && value.length > 5000) {
      issues.push(`${field.key}: nilai terlalu panjang`);
    }
    const fieldPattern = field.pattern === "^[0-9]{16}$" ? /^[0-9]{16}$/ : null;
    if (
      typeof value === "string" &&
      value &&
      field.pattern &&
      (!fieldPattern || !fieldPattern.test(value))
    ) {
      issues.push(`${field.key}: format tidak valid`);
    }
    if (typeof value === "string" && value && field.options && !field.options.includes(value)) {
      issues.push(`${field.key}: pilihan tidak valid`);
    }
  }

  const byKey = new Map(draft.documents.map((document) => [document.field_key, document]));
  for (const policy of service.documents) {
    const document = byKey.get(policy.field_key);
    if (policy.required && !document) {
      missingDocuments.push(policy.field_key);
      continue;
    }
    if (!document) continue;
    if (!policy.mime_types.includes(document.mime_type)) {
      issues.push(`${policy.field_key}: format berkas tidak didukung`);
    }
    if (document.size_bytes > policy.max_bytes) {
      issues.push(`${policy.field_key}: ukuran berkas melebihi batas`);
    }
    if (!document.filename || document.filename.includes("/") || document.filename.includes("\\")) {
      issues.push(`${policy.field_key}: nama berkas tidak valid`);
    }
  }

  return {
    valid: missingFields.length === 0 && missingDocuments.length === 0 && issues.length === 0,
    missing_fields: missingFields.slice(0, 20),
    missing_documents: missingDocuments.slice(0, 20),
    issues: issues.slice(0, 20),
  };
}
