import type { ApplicationStatus } from "@/types/api"

const config: Record<ApplicationStatus, { label: string; className: string }> = {
  pending: { label: "Menunggu", className: "border-amber-200 bg-amber-50 text-amber-800" },
  approved: { label: "Disetujui", className: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  rejected: { label: "Ditolak", className: "border-red-200 bg-red-50 text-red-800" },
}

export default function StatusBadge({ status }: { status: ApplicationStatus }) {
  const item = config[status]
  return <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${item.className}`}>{item.label}</span>
}
