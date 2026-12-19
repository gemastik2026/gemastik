import { Badge } from "@/components/ui/badge";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";

export function ResourceOwnerLabel({ owner }: { owner: ResourceOwnerSummary }) {
  if (owner.ownerScope === "platform") {
    return <Badge variant="outline">Platform</Badge>;
  }
  const status = owner.institutionStatus === "active" ? "Aktif" : "Tidak aktif";
  return (
    <Badge variant="outline">
      {owner.institutionName ?? owner.institutionSlug ?? "Instansi"} · {status}
    </Badge>
  );
}
