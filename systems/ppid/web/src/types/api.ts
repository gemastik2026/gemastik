export type ApplicationStatus = "pending" | "in_progress" | "approved" | "rejected";

export interface AuthUser {
  id?: number | undefined;
  id_user?: number | undefined;
  username: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  skip?: number | undefined;
  limit?: number | undefined;
  page?: number | undefined;
  page_size?: number | undefined;
  server_now?: string | undefined;
  categories?: string[] | undefined;
}

export interface ApplicationFile {
  id: number;
  jenis_berkas: string;
  nama_file_asli: string;
  tipe_mime: string;
  ukuran_file: number;
  uploaded_at: string;
}

export interface ApplicationSummary {
  id: number;
  ticket_number: string;
  nama_lengkap: string;
  rincian_informasi: string;
  status: ApplicationStatus;
  created_at: string;
  first_responded_at: string | null;
  processed_at: string | null;
}

export interface ApplicationDetail extends ApplicationSummary {
  nik: string;
  alamat: string;
  pekerjaan: string;
  no_telpon: string;
  email: string;
  tujuan_penggunaan: string;
  cara_memperoleh: string;
  cara_mendapatkan_salinan: string;
  admin_response: string | null;
  rejection_reason: string | null;
  first_responded_by_user_id: number | null;
  processed_by_user_id: number | null;
  updated_at: string;
  server_now?: string | undefined;
  berkas: ApplicationFile[];
}

export interface PublicApplicationStatus {
  ticket_number: string;
  rincian_informasi: string;
  status: ApplicationStatus;
  created_at: string;
  first_responded_at: string | null;
  processed_at: string | null;
  admin_response: string | null;
  rejection_reason: string | null;
  result_file: {
    id: number;
    nama_file_asli: string;
    tipe_mime: string;
    ukuran_file: number;
  } | null;
}

export interface DashboardStats {
  total: number;
  pending: number;
  in_progress: number;
  approved: number;
  rejected: number;
  objections_total: number;
  objections_pending: number;
  objections_in_progress: number;
  objections_responded: number;
}

export type ObjectionStatus = "pending" | "in_progress" | "responded";

export interface ObjectionSummary {
  id: number;
  ticket_number: string;
  nomor_permohonan: string;
  nama_lengkap: string;
  jenis_keberatan: string;
  status: ObjectionStatus;
  created_at: string;
  first_responded_at: string | null;
  processed_at: string | null;
}

export interface ObjectionFile {
  id: number;
  jenis_berkas?: string | undefined;
  nama_file_asli: string;
  tipe_mime: string;
  ukuran_file: number;
  uploaded_at: string;
}

export interface ObjectionDetail extends ObjectionSummary {
  permohonan_id: number;
  alamat: string;
  no_telpon: string;
  email: string;
  alasan_keberatan: string;
  kasus_posisi: string;
  pernyataan_disetujui: boolean;
  admin_response: string | null;
  first_responded_by_user_id: number | null;
  processed_by_user_id: number | null;
  updated_at: string;
  server_now?: string | undefined;

  berkas: ObjectionFile | null;

  berkas_items?: ObjectionFile[] | undefined;
}

export interface PublicApplicationArchive {
  id: number;
  ticket_number: string;
  rincian_informasi: string;
  status: Extract<ApplicationStatus, "approved" | "rejected">;
  created_at: string;
  processed_at: string | null;
}

export interface ApplicationArchiveResponse extends PaginatedResponse<PublicApplicationArchive> {
  years: number[];
}

export interface DashboardActivityPoint {
  date: string;
  requests: number;
  objections: number;
}

export interface PerformanceMetric {
  average_seconds: number | null;
  count: number;
}

export interface ServicePerformance {
  first_response: PerformanceMetric;
  resolution: PerformanceMetric;
}

export interface DashboardPerformance {
  days: number;
  period: {
    start: string;
    end: string;
  };
  requests: ServicePerformance;
  objections: ServicePerformance;
}

export interface DashboardData {
  stats: DashboardStats;
  activity: DashboardActivityPoint[];
  recent_requests: ApplicationSummary[];
}
