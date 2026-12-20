type ManagementStatusTone = "neutral" | "information" | "success" | "warning" | "danger";
export type ManagementStatusView = {
  label: string;
  tone: ManagementStatusTone;
  icon: "circle" | "info" | "check" | "warning" | "error";
};

const statuses: Record<string, ManagementStatusView> = {
  active: { label: "Aktif", tone: "success", icon: "check" },
  inactive: { label: "Nonaktif", tone: "neutral", icon: "circle" },
  pending: { label: "Menunggu", tone: "information", icon: "info" },
  processing: { label: "Diproses", tone: "information", icon: "info" },
  sending: { label: "Dikirim", tone: "information", icon: "info" },
  sent: { label: "Terkirim", tone: "success", icon: "check" },
  ready: { label: "Siap", tone: "success", icon: "check" },
  healthy: { label: "Sehat", tone: "success", icon: "check" },
  published: { label: "Dipublikasikan", tone: "success", icon: "check" },
  passed: { label: "Lulus", tone: "success", icon: "check" },
  success: { label: "Berhasil", tone: "success", icon: "check" },
  accepted: { label: "Diterima", tone: "success", icon: "check" },
  draft: { label: "Draft", tone: "neutral", icon: "circle" },
  archived: { label: "Arsip", tone: "neutral", icon: "circle" },
  expired: { label: "Kedaluwarsa", tone: "warning", icon: "warning" },
  revoked: { label: "Dicabut", tone: "warning", icon: "warning" },
  stale: { label: "Terlambat", tone: "warning", icon: "warning" },
  degraded: { label: "Terdegradasi", tone: "warning", icon: "warning" },
  blocked: { label: "Terblokir", tone: "warning", icon: "warning" },
  confirmation_required: {
    label: "Perlu konfirmasi",
    tone: "warning",
    icon: "warning",
  },
  model_missing: {
    label: "Model belum tersedia",
    tone: "warning",
    icon: "warning",
  },
  unknown: { label: "Tidak pasti", tone: "warning", icon: "warning" },
  unavailable: { label: "Tidak tersedia", tone: "danger", icon: "error" },
  unhealthy: { label: "Bermasalah", tone: "danger", icon: "error" },
  failing: { label: "Bermasalah", tone: "danger", icon: "error" },
  tunnel_unavailable: {
    label: "Tunnel tidak tersedia",
    tone: "danger",
    icon: "error",
  },
  ollama_unavailable: {
    label: "Layanan AI tidak tersedia",
    tone: "danger",
    icon: "error",
  },
  failed: { label: "Gagal", tone: "danger", icon: "error" },
  failure: { label: "Gagal", tone: "danger", icon: "error" },
  uploaded: { label: "Terunggah", tone: "information", icon: "info" },
  parsing: { label: "Memparsing", tone: "information", icon: "info" },
  awaiting_review: {
    label: "Menunggu tinjauan",
    tone: "warning",
    icon: "warning",
  },
  rejected: { label: "Ditolak", tone: "danger", icon: "error" },
  approved: { label: "Disetujui", tone: "success", icon: "check" },
  indexing: { label: "Mengindeks", tone: "information", icon: "info" },
  parse_failed: { label: "Gagal memproses", tone: "danger", icon: "error" },
  index_failed: { label: "Gagal memproses", tone: "danger", icon: "error" },
};

export function projectManagementStatus(status: string): ManagementStatusView {
  return statuses[status] ?? { label: status, tone: "neutral", icon: "circle" };
}
