import { AdminStatusBadge } from "@/components/admin/status-badge";
import type { ApplicationStatus } from "@/types/api";

export default function StatusBadge({ status }: { status: ApplicationStatus }) {
  return <AdminStatusBadge kind="application" status={status} />;
}
