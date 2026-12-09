import { CheckCircle2, Circle, CircleAlert, CircleHelp, Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { projectManagementStatus } from "@/lib/management/status";

export type VisibleStatus = string;

const icons = {
  circle: Circle,
  info: Info,
  check: CheckCircle2,
  warning: CircleAlert,
  error: CircleHelp,
} as const;

export function StatusBadge({ status }: { status: string }) {
  const view = projectManagementStatus(status);
  const Icon = icons[view.icon];
  return (
    <Badge
      variant="outline"
      className="management-status gap-1.5 rounded-full"
      data-tone={view.tone}
    >
      <Icon data-testid="status-icon" aria-hidden="true" className="size-3.5" />
      {view.label}
    </Badge>
  );
}
