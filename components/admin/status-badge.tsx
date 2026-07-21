import { Badge } from "@/components/ui/badge";

const labels = {
  active: "Aktif",
  inactive: "Nonaktif",
  pending: "Menunggu",
  accepted: "Diterima",
  expired: "Kedaluwarsa",
  revoked: "Dicabut",
  processing: "Diproses",
  ready: "Siap",
  failed: "Gagal",
  draft: "Draft",
  published: "Dipublikasikan",
  passed: "Lulus",
  healthy: "Sehat",
  unhealthy: "Bermasalah",
  unknown: "Tidak pasti",
} as const;

export type VisibleStatus = keyof typeof labels;

export function StatusBadge({ status }: { status: VisibleStatus }) {
  return (
    <Badge
      variant={
        status === "failed" || status === "unhealthy"
          ? "destructive"
          : "secondary"
      }
    >
      {labels[status]}
    </Badge>
  );
}
