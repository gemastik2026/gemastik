import { addSourceAction } from "./actions";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ResourceOwnerFilter } from "@/components/admin/resource-owner-filter";
import { KnowledgeIntakeQueue } from "@/components/knowledge/knowledge-intake-queue";
import { KnowledgeItemCollection } from "@/components/knowledge/knowledge-item-collection";
import { AddSourceSurface } from "@/components/knowledge/add-source-surface";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
import { createPlatformKnowledgeRouteContext } from "@/components/knowledge/knowledge-route-context";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import {
  getKnowledgeCollection,
  getKnowledgeOwnerFilterOptions,
  parseKnowledgeCollectionQuery,
  parseKnowledgeOwnerFilter,
} from "@/lib/knowledge/queries";
import { getKnowledgeIntakeQueue } from "@/lib/knowledge/service";
import { hrefWithQuery } from "@/lib/management/query";
import { PLATFORM_PAGE_SIZE, paginationHref, parsePageParam } from "@/lib/management/pagination";
import type { KnowledgeProcessingStatus } from "@/lib/knowledge/types";
import { t } from "@/lib/i18n";

const typeOptions = [
  { value: "", label: "Semua jenis" },
  { value: "file", label: "File" },
  { value: "text", label: "Teks" },
  { value: "url", label: "URL" },
  { value: "web", label: "Web" },
] as const;

const statusOrder: KnowledgeProcessingStatus[] = [
  "awaiting_review",
  "ready",
  "parsing",
  "indexing",
  "pending",
  "processing",
  "rejected",
  "parse_failed",
  "index_failed",
  "failed",
  "uploaded",
  "approved",
  "superseded",
];

const statusLabels: Record<KnowledgeProcessingStatus, string> = {
  uploaded: "Terunggah",
  parsing: "Memparsing",
  awaiting_review: "Menunggu review",
  rejected: "Ditolak",
  approved: "Disetujui",
  indexing: "Mengindeks",
  ready: "Siap",
  parse_failed: "Gagal parse",
  index_failed: "Gagal indeks",
  pending: "Menunggu",
  processing: "Diproses",
  failed: "Gagal",
  superseded: "Tergantikan",
};

export default async function PlatformKnowledgePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requirePlatformAdmin();
  const context = createPlatformKnowledgeContext(actor);
  const management = context.management;
  const raw = await searchParams;
  const ownerFilter = parseKnowledgeOwnerFilter(raw["owner"]);
  const query = parseKnowledgeCollectionQuery(raw);
  query.page = query.page ?? 1;
  query.cursor = null;
  query.pageSize = PLATFORM_PAGE_SIZE;
  query.limit = PLATFORM_PAGE_SIZE;
  const intakePage = parsePageParam(raw["intakePage"]);
  const routeContext = createPlatformKnowledgeRouteContext();

  const [intake, page, ownerOptions] = await Promise.all([
    getKnowledgeIntakeQueue(context, { page: intakePage, pageSize: PLATFORM_PAGE_SIZE }),
    getKnowledgeCollection({ management, ownerFilter, query }),
    getKnowledgeOwnerFilterOptions(management),
  ]);

  const ownerFilterValue =
    ownerFilter.kind === "all"
      ? undefined
      : ownerFilter.kind === "platform"
        ? "platform"
        : ownerFilter.institutionId;
  const pathname = "/platform/knowledge";
  const current = {
    search: query.search ?? undefined,
    type: query.type ?? undefined,
    status: query.status ?? undefined,
    owner: ownerFilterValue,
    page: query.page && query.page > 1 ? String(query.page) : undefined,
    intakePage: intakePage > 1 ? String(intakePage) : undefined,
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Knowledge"
        description="Kelola sumber pengetahuan milik Platform dan institusi sesuai pemilik aktualnya."
        action={
          <AddSourceSurface
            onSubmit={addSourceAction}
            batchBasePath="/platform/knowledge/batches"
            ownerOptions={[
              { value: "platform", label: "Platform" },
              ...ownerOptions
                .filter((option) => option.institutionStatus === "active")
                .map((option): PlatformOwnerOption => ({
                  value: option.institutionId ?? "",
                  label: `${String(option.institutionName ?? option.institutionSlug)} · Aktif`,
                })),
            ]}
          />
        }
      />
      <KnowledgeIntakeQueue
        routeContext={routeContext}
        items={intake.items}
        pagination={intake}
        pathname={pathname}
        current={{
          owner: ownerFilterValue,
          search: query.search,
          type: query.type,
          status: query.status,
          page: current.page,
        }}
      />
      <CollectionToolbar
        search={query.search ?? ""}
        searchLabel="Cari sumber"
        hidden={intakePage > 1 ? { intakePage: String(intakePage) } : undefined}
        filters={
          <>
            <ResourceOwnerFilter
              owner={ownerFilterValue}
              ownerOptions={ownerOptions.map((option) => ({
                value: option.institutionId ?? "",
                label: `${String(option.institutionName ?? option.institutionSlug)} · ${option.institutionStatus === "active" ? "Aktif" : "Tidak aktif"}`,
              }))}
            />
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t("ui.jenis.fabb2b5c")}
              <select
                name="type"
                defaultValue={query.type ?? ""}
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors"
              >
                {typeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t("ui.status.bae7d5be")}
              <select
                name="status"
                defaultValue={query.status ?? ""}
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors"
              >
                <option value="">{t("ui.semua-status.baa2adda")}</option>
                {statusOrder.map((status) => (
                  <option key={status} value={status}>
                    {statusLabels[status]}
                  </option>
                ))}
              </select>
            </label>
          </>
        }
      />
      <div role="group" aria-label="Jumlah berdasarkan status" className="flex flex-wrap gap-2">
        {statusOrder
          .filter((status) => page.statusCounts[status] > 0)
          .map((status) => (
            <a
              key={status}
              href={hrefWithQuery(pathname, current, {
                status: status === query.status ? null : status,
                cursor: null,
                page: null,
              })}
              className={`inline-flex h-7 items-center gap-1.5 rounded-full border border-input px-3 text-sm font-medium transition-colors ${
                status === query.status
                  ? "border-primary bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              aria-current={status === query.status ? "true" : undefined}
            >
              {statusLabels[status]} {page.statusCounts[status]}
            </a>
          ))}
      </div>
      {page.items.length ? (
        <KnowledgeItemCollection routeContext={routeContext} items={page.items} />
      ) : (
        <PageState
          kind={page.filtered ? "filtered-empty" : "empty"}
          title={page.filtered ? "Tidak ada sumber" : "Belum ada sumber Knowledge"}
          description={
            page.filtered
              ? "Ubah filter untuk melihat sumber lain."
              : "Unggah atau scraping sumber terlebih dahulu."
          }
        />
      )}
      <NumberedPagination
        page={page.page ?? query.page}
        pageSize={page.pageSize ?? query.limit}
        totalItems={page.totalItems ?? page.totalCount}
        hrefForPage={(target) => paginationHref(pathname, current, "page", target)}
        showSinglePage
      />
    </div>
  );
}
