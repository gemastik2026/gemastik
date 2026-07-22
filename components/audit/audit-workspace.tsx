import { AuditTable } from "@/components/audit/audit-table";
import { AuditActiveFilters } from "@/components/audit/audit-active-filters";
import { AuditFilters } from "@/components/audit/audit-filters";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageState } from "@/components/admin/page-state";
import { hrefWithQuery } from "@/lib/management/query";
import type { AuditListItem } from "@/lib/audit/service";

type FilterValues = Partial<Record<"actor" | "action" | "object" | "result" | "start" | "end", string>>;

export function AuditWorkspace({
  institutionSlug,
  filters,
  events,
  previousCursor,
  nextCursor,
  pathname,
  current,
}: {
  institutionSlug: string;
  filters: FilterValues;
  events: AuditListItem[];
  previousCursor: string | null;
  nextCursor: string | null;
  pathname: string;
  current: Record<string, string | undefined>;
}) {
  return <div className="flex flex-col gap-6">
    <AuditFilters values={filters} />
    <AuditActiveFilters
      pathname={pathname}
      values={filters}
      current={new URLSearchParams(
        Object.entries(current).filter(([, v]) => v !== undefined) as [string, string][],
      )}
    />
    {events.length > 0
      ? <AuditTable events={events} />
      : <PageState
          kind={Object.values(filters).some((v) => v !== undefined && v !== "") ? "filtered-empty" : "empty"}
          title={
            Object.values(filters).some((v) => v !== undefined && v !== "")
              ? "Tidak ada aktivitas yang cocok"
              : "Belum ada aktivitas"
          }
          description={
            Object.values(filters).some((v) => v !== undefined && v !== "")
              ? "Ubah filter untuk melihat aktivitas lain."
              : "Aktivitas administratif akan muncul di sini."
          }
        />}
    <CursorPagination
      previousHref={previousCursor ? hrefWithQuery(pathname, current, { cursor: previousCursor }) : null}
      nextHref={nextCursor ? hrefWithQuery(pathname, current, { cursor: nextCursor }) : null}
    />
  </div>;
}
