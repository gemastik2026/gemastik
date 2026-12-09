import { AuditTable } from "@/components/audit/audit-table";
import { AuditActiveFilters } from "@/components/audit/audit-active-filters";
import { AuditFilters } from "@/components/audit/audit-filters";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageState } from "@/components/admin/page-state";
import { hrefWithQuery } from "@/lib/management/query";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import type { AuditListItem, AuditOwnerOption } from "@/lib/audit/service";

type FilterValues = Partial<Record<"actor" | "action" | "object" | "result" | "owner" | "start" | "end", string>>;

export function AuditWorkspace({
  scope = "workspace",
  institutionSlug: _institutionSlug,
  ownerOptions,
  filters,
  events,
  previousCursor,
  nextCursor,
  pathname,
  current,
  pageInfo,
}: {
  scope?: "platform" | "workspace";
  institutionSlug?: string;
  ownerOptions?: AuditOwnerOption[];
  filters: FilterValues;
  events: AuditListItem[];
  previousCursor: string | null;
  nextCursor: string | null;
  pathname: string;
  current: Record<string, string | undefined>;
  pageInfo?: PageMeta;
}) {
  const showOwner = scope === "platform";
  const ownerLabels = Object.fromEntries([
    ["owner:platform", "Platform"],
    ...(ownerOptions ?? []).map((option) => [`owner:${option.value}`, option.label]),
  ]);
  return <div className="flex flex-col gap-6">
    <AuditFilters values={filters} ownerOptions={showOwner ? ownerOptions ?? [] : undefined} />
    <AuditActiveFilters
      pathname={pathname}
      values={filters}
      valueLabels={showOwner ? ownerLabels : undefined}
      current={new URLSearchParams(
        Object.entries(current).filter(([, v]) => v !== undefined) as [string, string][],
      )}
    />
    {events.length > 0
      ? <AuditTable events={events} showOwner={showOwner} />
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
    {pageInfo ? <NumberedPagination
      page={pageInfo.page}
      pageSize={pageInfo.pageSize}
      totalItems={pageInfo.totalItems}
      hrefForPage={(page) => paginationHref(pathname, current, "page", page)}
      showSinglePage
    /> : <CursorPagination
      previousHref={previousCursor ? hrefWithQuery(pathname, current, { cursor: previousCursor }) : null}
      nextHref={nextCursor ? hrefWithQuery(pathname, current, { cursor: nextCursor }) : null}
    />}
  </div>;
}
