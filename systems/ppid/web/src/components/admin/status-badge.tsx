import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { ApplicationStatus, ObjectionStatus } from "@/types/api";

type AdminStatusBadgeProps =
  | {
      kind: "application";
      status: ApplicationStatus;
      className?: string | undefined;
    }
  | {
      kind: "objection";
      status: ObjectionStatus;
      className?: string | undefined;
    };

const statusConfig = {
  application: {
    pending: {
      label: "Menunggu",
      variant: "outline",
      className: "bg-transparent text-muted-foreground",
    },
    in_progress: {
      label: "Sedang Diproses",
      variant: "secondary",
      className: "bg-accent text-primary",
    },
    approved: {
      label: "Disetujui",
      variant: "default",
      className: "bg-primary text-primary-foreground",
    },
    rejected: {
      label: "Ditolak",
      variant: "destructive",
      className: "",
    },
  },
  objection: {
    pending: {
      label: "Menunggu",
      variant: "outline",
      className: "bg-transparent text-muted-foreground",
    },
    in_progress: {
      label: "Sedang Diproses",
      variant: "secondary",
      className: "bg-accent text-primary",
    },
    responded: {
      label: "Ditanggapi",
      variant: "secondary",
      className: "bg-secondary text-secondary-foreground",
    },
  },
} as const;

export function AdminStatusBadge({ kind, status, className }: AdminStatusBadgeProps) {
  const item =
    kind === "application" ? statusConfig.application[status] : statusConfig.objection[status];

  return (
    <Badge
      variant={item.variant}
      className={cn("rounded-full px-2.5 py-1 text-xs font-semibold", item.className, className)}
      aria-label={`${kind === "application" ? "Status permohonan" : "Status keberatan"}: ${item.label}`}
    >
      {item.label}
    </Badge>
  );
}
