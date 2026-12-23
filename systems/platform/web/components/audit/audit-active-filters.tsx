import Link from "next/link";
import { XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { t } from "@/lib/i18n";

const filterLabels: Record<string, string> = {
  actor: "Aktor",
  action: "Aksi",
  object: "Objek",
  result: "Hasil",
  owner: "Pemilik",
  start: "Mulai",
  end: "Selesai",
};

type FilterValues = Partial<
  Record<"actor" | "action" | "object" | "result" | "owner" | "start" | "end", string>
>;

function chipHref(pathname: string, current: URLSearchParams, key: string) {
  const next = new URLSearchParams(current);
  next.delete(key);
  next.delete("cursor");
  next.delete("page");
  const serialized = next.toString();
  return serialized ? `${pathname}?${serialized}` : pathname;
}

export function AuditActiveFilters({
  pathname,
  values,
  current,
  valueLabels = {},
}: {
  pathname: string;
  values: FilterValues;
  current: URLSearchParams;
  valueLabels?: Record<string, string> | undefined;
}) {
  const entries = Object.entries(values).filter(([, v]) => Boolean(v));
  if (entries.length === 0) return null;
  return (
    <section aria-label="Filter aktif" className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">{t("ui.filter-aktif.6a14035e")}</span>
      {entries.map(([key, value]) => (
        <Badge key={key} variant="secondary" className="gap-1">
          {filterLabels[key] ?? key}: {valueLabels[`${key}:${value}`] ?? value}
          <Link
            href={chipHref(pathname, current, key)}
            aria-label={`Hapus filter ${filterLabels[key] ?? key}`}
            className="inline-flex size-3.5 items-center justify-center rounded-full hover:bg-muted-foreground/20"
          >
            <XIcon className="size-3" />
          </Link>
        </Badge>
      ))}
    </section>
  );
}
