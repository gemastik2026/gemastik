type ServiceField = {
  key: string;
  label: string;
  type: "text" | "textarea" | "date" | "select";
  required: boolean;
  options?: string[] | undefined;
  pattern?: string | undefined;
};

type ServiceDocumentPolicy = {
  field_key: string;
  label: string;
  required: boolean;
  mime_types: string[];
  max_bytes: number;
};

export type ServiceDefinition = {
  code: string;
  name: string;
  description: string;
  external_handoff: boolean;
  handoff_message: string;
  fields: ServiceField[];
  documents: ServiceDocumentPolicy[];
};

export type DraftDocument = {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  data?: string | null | undefined;
  sha256?: string | null | undefined;
};

export type DraftValidation = {
  valid: boolean;
  missing_fields: string[];
  missing_documents: string[];
  issues: string[];
};

export const SERVICE_CATALOG: ServiceDefinition[] = [
  {
    code: "research_clearance",
    name: "Surat Keterangan Penelitian, KKL, atau KKN",
    description:
      "Permohonan keterangan penelitian, praktik lapangan, atau pengabdian di Bojonegoro.",
    external_handoff: false,
    handoff_message: "",
    fields: [
      {
        key: "applicant_name",
        label: "Nama pemohon",
        type: "text",
        required: true,
      },
      {
        key: "applicant_type",
        label: "Jenis pemohon",
        type: "select",
        required: true,
        options: ["individual", "organization"],
      },
      {
        key: "project_title",
        label: "Judul kegiatan",
        type: "text",
        required: true,
      },
      {
        key: "location",
        label: "Lokasi kegiatan",
        type: "textarea",
        required: true,
      },
      {
        key: "start_date",
        label: "Tanggal mulai",
        type: "date",
        required: true,
      },
      {
        key: "end_date",
        label: "Tanggal selesai",
        type: "date",
        required: true,
      },
    ],
    documents: [
      {
        field_key: "research_letter",
        label: "Surat pengantar",
        required: true,
        mime_types: ["application/pdf"],
        max_bytes: 5_242_880,
      },
      {
        field_key: "proposal",
        label: "Proposal kegiatan",
        required: true,
        mime_types: ["application/pdf"],
        max_bytes: 10_485_760,
      },
    ],
  },
  {
    code: "advertisement_permit",
    name: "Izin Reklame",
    description: "Permohonan izin pemasangan reklame pada lokasi yang diajukan.",
    external_handoff: false,
    handoff_message: "",
    fields: [
      {
        key: "applicant_name",
        label: "Nama pemohon",
        type: "text",
        required: true,
      },
      {
        key: "business_name",
        label: "Nama usaha atau organisasi",
        type: "text",
        required: true,
      },
      {
        key: "placement",
        label: "Lokasi pemasangan",
        type: "textarea",
        required: true,
      },
      {
        key: "dimensions",
        label: "Ukuran reklame",
        type: "text",
        required: true,
      },
      {
        key: "duration",
        label: "Durasi pemasangan",
        type: "text",
        required: true,
      },
    ],
    documents: [
      {
        field_key: "design",
        label: "Desain reklame",
        required: true,
        mime_types: ["application/pdf", "image/jpeg", "image/png"],
        max_bytes: 10_485_760,
      },
      {
        field_key: "location_photo",
        label: "Foto lokasi",
        required: true,
        mime_types: ["image/jpeg", "image/png"],
        max_bytes: 5_242_880,
      },
    ],
  },
  {
    code: "health_worker_permit",
    name: "Izin Tenaga Kesehatan atau Tenaga Medis",
    description: "Pengajuan izin praktik tenaga kesehatan dengan pemeriksaan berkas oleh petugas.",
    external_handoff: true,
    handoff_message:
      "Tahap lanjutan dapat memerlukan OSS atau sistem nasional terkait; sistem ini tidak mengklaim tahap eksternal berhasil.",
    fields: [
      {
        key: "applicant_name",
        label: "Nama tenaga kesehatan",
        type: "text",
        required: true,
      },
      {
        key: "nik",
        label: "NIK",
        type: "text",
        required: true,
        pattern: "^[0-9]{16}$",
      },
      {
        key: "profession",
        label: "Profesi",
        type: "select",
        required: true,
        options: ["nurse", "midwife", "pharmacist", "doctor", "other"],
      },
      {
        key: "facility_name",
        label: "Nama fasilitas",
        type: "text",
        required: true,
      },
      {
        key: "service_address",
        label: "Alamat praktik",
        type: "textarea",
        required: true,
      },
    ],
    documents: [
      {
        field_key: "identity",
        label: "Identitas pemohon",
        required: true,
        mime_types: ["application/pdf", "image/jpeg", "image/png"],
        max_bytes: 5_242_880,
      },
      {
        field_key: "diploma",
        label: "Ijazah atau sertifikat profesi",
        required: true,
        mime_types: ["application/pdf"],
        max_bytes: 10_485_760,
      },
      {
        field_key: "practice_recommendation",
        label: "Rekomendasi praktik",
        required: true,
        mime_types: ["application/pdf"],
        max_bytes: 5_242_880,
      },
    ],
  },
];

export function serviceDefinition(serviceCode: string): ServiceDefinition | undefined {
  return SERVICE_CATALOG.find((service) => service.code === serviceCode);
}

export function validateDraft(
  serviceCode: string,
  payload: Record<string, unknown>,
  documents: DraftDocument[],
): DraftValidation {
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
    const value = payload[field.key];
    if (
      field.required &&
      (value === null || value === undefined || (typeof value === "string" && !value.trim()))
    ) {
      missingFields.push(field.key);
      continue;
    }
    const text = typeof value === "string" ? value : undefined;
    if (value !== null && value !== undefined && text === undefined) {
      issues.push(`${field.key}: nilai harus berupa teks`);
    }
    if (text !== undefined && text.length > 5000) {
      issues.push(`${field.key}: nilai terlalu panjang`);
    }
    const fieldPattern = field.pattern === "^[0-9]{16}$" ? /^[0-9]{16}$/ : null;
    if (text && field.pattern && (!fieldPattern || !fieldPattern.test(text))) {
      issues.push(`${field.key}: format tidak valid`);
    }
    if (text && field.options && !field.options.includes(text)) {
      issues.push(`${field.key}: pilihan tidak valid`);
    }
  }

  const byKey = new Map(documents.map((document) => [document.field_key, document]));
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
    const filename = document.filename;
    if (!filename || filename.includes("/") || filename.includes("\\")) {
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
