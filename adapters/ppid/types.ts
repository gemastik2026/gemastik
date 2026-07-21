export type ApplicationDraft = {
  applicantName: string;
  email: string;
  informationRequested: string;
  purpose: string;
};

export type TestApplication = {
  reference: string;
  draft: ApplicationDraft;
  status: "submitted" | "under_review" | "completed";
  idempotencyKey: string;
  inputChecksum: string;
  createdAt: string;
  updatedAt: string;
};

export type InformationRequestDraft = {
  nama_lengkap: string;
  nik: string;
  alamat: string;
  pekerjaan: string;
  no_telpon: string;
  email: string;
  rincian_informasi: string;
  tujuan_penggunaan: string;
  cara_memperoleh: string;
  cara_mendapatkan_salinan: string;
};

export type PermohonanRecord = {
  ticket_number: string;
  draft: InformationRequestDraft;
  status: "submitted" | "under_review" | "completed" | "rejected";
  idempotency_key: string;
  input_checksum: string;
  createdAt: string;
  updatedAt: string;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
};

export type PermohonanInfo = {
  ticket_number: string;
  rincian_informasi: string;
  status: string;
  created_at: string;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
};

export type AdapterData = {
  applications: TestApplication[];
  permohonans: PermohonanRecord[];
};
