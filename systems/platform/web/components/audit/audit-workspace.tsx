import { AuditTable } from "@/components/audit/audit-table";
import { AuditActiveFilters } from "@/components/audit/audit-active-filters";
import { AuditFilters } from "@/components/audit/audit-filters";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageState } from "@/components/admin/page-state";
import { hrefWithQuery } from "@/lib/management/query";
import { paginationHref, type PageMeta } from "@/lib/management/pagination";
import type { AuditListItem, AuditOwnerOption } from "@/lib/audit/service";

type FilterValues = Partial<
  Record<"actor" | "action" | "object" | "result" | "owner" | "start" | "end", string>
>;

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
  scope?: "platform" | "workspace" | undefined;
  institutionSlug?: string | undefined;
  ownerOptions?: AuditOwnerOption[] | undefined;
  filters: FilterValues;
  events: AuditListItem[];
  previousCursor: string | null;
  nextCursor: string | null;
  pathname: string;
  current: Record<string, string | undefined>;
  pageInfo?: PageMeta | undefined;
}) {
  const showOwner = scope === "platform";
  const ownerLabels: Record<string, string> = Object.fromEntries([
    ["owner:platform", "Platform"] as const,
    ...(ownerOptions ?? []).map((option) => [`owner:${option.value}`, option.label] as const),
  ]);
  const hasActiveFilters = Object.values(filters).some((value) => Boolean(value));
  return (
    <div className="flex flex-col gap-6">
      <AuditFilters values={filters} ownerOptions={showOwner ? (ownerOptions ?? []) : undefined} />
      <AuditActiveFilters
        pathname={pathname}
        values={filters}
        valueLabels={showOwner ? ownerLabels : undefined}
        current={
          new URLSearchParams(
            Object.entries(current).filter(
              (entry): entry is [string, string] => entry[1] !== undefined,
            ),
          )
        }
      />
      {events.length > 0 ? (
        <AuditTable events={events} showOwner={showOwner} />
      ) : (
        <PageState
          kind={hasActiveFilters ? "filtered-empty" : "empty"}
          title={hasActiveFilters ? "Tidak ada aktivitas yang cocok" : "Belum ada aktivitas"}
          description={
            hasActiveFilters
              ? "Ubah filter untuk melihat aktivitas lain."
              : "Aktivitas administratif akan muncul di sini."
          }
        />
      )}
      {pageInfo ? (
        <NumberedPagination
          page={pageInfo.page}
          pageSize={pageInfo.pageSize}
          totalItems={pageInfo.totalItems}
          hrefForPage={(page) => paginationHref(pathname, current, "page", page)}
          showSinglePage
        />
      ) : (
        <CursorPagination
          previousHref={
            previousCursor ? hrefWithQuery(pathname, current, { cursor: previousCursor }) : null
          }
          nextHref={nextCursor ? hrefWithQuery(pathname, current, { cursor: nextCursor }) : null}
        />
      )}
    </div>
  );
}
