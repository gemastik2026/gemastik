"use client";

import { CheckCircle2, Circle, CircleAlert, CircleHelp, Info } from "lucide-react";
import Lozenge from "@atlaskit/lozenge/new/lozenge";
import { projectManagementStatus } from "@/lib/management/status";

export type VisibleStatus = string;

const icons = {
  circle: Circle,
  info: Info,
  check: CheckCircle2,
  warning: CircleAlert,
  error: CircleHelp,
} as const;

const appearances = {
  neutral: "neutral",
  information: "information",
  success: "success",
  warning: "warning",
  danger: "danger",
} as const;

export function StatusBadge({ status }: { status: string }) {
  const view = projectManagementStatus(status);
  const Icon = icons[view.icon];
  return (
    <span
      className="management-status gap-1.5 rounded-full"
      data-tone={view.tone}
      data-status={status}
    >
      <span data-testid="status-icon" aria-hidden="true" className="management-status__icon">
        <Icon className="size-3.5" />
      </span>
      <Lozenge appearance={appearances[view.tone]}>{view.label}</Lozenge>
    </span>
  );
}
