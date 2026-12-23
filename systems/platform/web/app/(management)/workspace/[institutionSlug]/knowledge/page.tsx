import { addSourceAction } from "./actions";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { KnowledgeIntakeQueue } from "@/components/knowledge/knowledge-intake-queue";
import { KnowledgeItemCollection } from "@/components/knowledge/knowledge-item-collection";
import { AddSourceSurface } from "@/components/knowledge/add-source-surface";
import { createWorkspaceKnowledgeRouteContext } from "@/components/knowledge/knowledge-route-context";
import { hrefWithQuery } from "@/lib/management/query";
import { getKnowledgeCollection, parseKnowledgeCollectionQuery } from "@/lib/knowledge/queries";
import { getKnowledgeIntakeQueue } from "@/lib/knowledge/service";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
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
  awaiting_review: "Menunggu tinjauan",
  rejected: "Ditolak",
  approved: "Disetujui",
  indexing: "Mengindeks",
  ready: "Siap",
  parse_failed: "Gagal memproses",
  index_failed: "Gagal memproses",
  pending: "Menunggu",
  processing: "Diproses",
  failed: "Gagal memproses",
  superseded: "Tergantikan",
};

export default async function KnowledgePage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionSlug }, raw] = await Promise.all([params, searchParams]);
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext({ actor, membership }, institutionSlug);
  const query = parseKnowledgeCollectionQuery(raw);
  const routeContext = createWorkspaceKnowledgeRouteContext(institutionSlug);

  const [intake, page] = await Promise.all([
    getKnowledgeIntakeQueue(context),
    getKnowledgeCollection({ management: context.management, ownerFilter: { kind: "all" }, query }),
  ]);

  const pathname = `/workspace/${institutionSlug}/knowledge`;
  const current = {
    search: query.search ?? undefined,
    type: query.type ?? undefined,
    status: query.status ?? undefined,
    cursor: query.cursor ? query.cursor.value : undefined,
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Basis Pengetahuan"
        description="Pantau pemrosesan, tinjau dokumen, dan terbitkan sumber untuk instansi ini. Gunakan Pengambilan Web untuk sumber dari situs web."
        action={
          <AddSourceSurface
            onSubmit={addSourceAction.bind(null, institutionSlug)}
            institutionName={membership.institutionName}
            batchBasePath={`/workspace/${institutionSlug}/knowledge/batches`}
            defaultOpen={raw["add"] === "1"}
          />
        }
      />
      <KnowledgeIntakeQueue institutionSlug={institutionSlug} items={intake} />
      <CollectionToolbar
        search={query.search ?? ""}
        searchLabel="Cari sumber"
        filters={
          <>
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
          title={
            page.filtered
              ? "Tidak ada sumber Basis Pengetahuan"
              : "Belum ada sumber Basis Pengetahuan"
          }
          description={
            page.filtered
              ? "Ubah filter status untuk melihat item lain."
              : "Tambahkan sumber terlebih dahulu untuk melihatnya di sini."
          }
        />
      )}
      <CursorPagination
        previousHref={
          page.previousCursor
            ? hrefWithQuery(pathname, current, { cursor: page.previousCursor })
            : null
        }
        nextHref={
          page.nextCursor ? hrefWithQuery(pathname, current, { cursor: page.nextCursor }) : null
        }
      />
    </div>
  );
}
