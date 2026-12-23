import { Badge } from "@/components/ui/badge";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import { t } from "@/lib/i18n";

export function ResourceOwnerLabel({ owner }: { owner: ResourceOwnerSummary }) {
  if (owner.ownerScope === "platform") {
    return <Badge variant="outline">{t("ui.platform.123a7f2f")}</Badge>;
  }
  const status = owner.institutionStatus === "active" ? "Aktif" : "Tidak aktif";
  return (
    <Badge variant="outline">
      {owner.institutionName ?? owner.institutionSlug ?? "Instansi"} · {status}
    </Badge>
  );
}
