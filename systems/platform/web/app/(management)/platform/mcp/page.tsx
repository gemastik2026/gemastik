import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import type { PlatformOwnerOption } from "@/components/admin/platform-owner-select";
import { McpCollection } from "@/components/mcp/mcp-collection";
import { Button } from "@/components/ui/button";
import { buttonVariants } from "@/components/ui/button-variants";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { getPage } from "@/lib/mcp/action-service";
import {
  getMcpOwnerFilterOptions,
  parseMcpCollectionQuery,
  parseMcpOwnerFilter,
} from "@/lib/mcp/queries";
import { PLATFORM_PAGE_SIZE } from "@/lib/management/pagination";
import { saveConnectionAction } from "./actions";
import { t } from "@/lib/i18n";

export default async function PlatformMcpConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const management = await requirePlatformManagementContext();
  const raw = await searchParams;
  const ownerFilter = parseMcpOwnerFilter(raw["owner"]);
  const ownerFilterValue =
    ownerFilter.kind === "all"
      ? undefined
      : ownerFilter.kind === "platform"
        ? "platform"
        : ownerFilter.institutionId;
  const query = parseMcpCollectionQuery(raw);
  query.page = query.page ?? 1;
  query.pageSize = PLATFORM_PAGE_SIZE;
  query.cursor = null;
  const [page, ownerOptions] = await Promise.all([
    getPage({ management, ownerFilter, query }),
    getMcpOwnerFilterOptions(management),
  ]);
  const addAction = (
    <Dialog>
      <DialogTrigger render={<Button />}>{t("ui.tambah-koneksi.d3eb99d9")}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ui.tambah-koneksi-mcp.69e5ef01")}</DialogTitle>
          <DialogDescription>{t("ui.daftarkan-endpoint-mcp-dan-simpa.1d3cce32")}</DialogDescription>
        </DialogHeader>
        <ConnectionForm
          allowReferenceAdapter={process.env.NODE_ENV === "development"}
          ownerOptions={[
            { value: "platform", label: "Platform" },
            ...ownerOptions
              .filter((option) => option.owner.institutionStatus === "active")
              .map((option): PlatformOwnerOption => ({
                value: option.owner.institutionId ?? "",
                label: `${String(option.owner.institutionName ?? option.owner.institutionSlug)} · Aktif`,
              })),
          ]}
          onSubmit={saveConnectionAction}
        />
      </DialogContent>
    </Dialog>
  );
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Integrasi MCP"
        description="Hubungkan layanan, temukan tool, petakan ke skill, dan uji secara transparan."
        action={addAction}
      />
      {page.items.length || page.filtered ? (
        <McpCollection
          page={page}
          basePath="/platform/mcp"
          search={query.search}
          health={query.health}
          ownerFilter={ownerFilterValue}
          ownerOptions={ownerOptions.map((option) => ({
            value: option.owner.institutionId ?? "",
            label: `${String(option.owner.institutionName ?? option.owner.institutionSlug)} · ${option.owner.institutionStatus === "active" ? "Aktif" : "Tidak aktif"}`,
          }))}
          showSinglePage
          empty={
            <PageState
              kind="filtered-empty"
              title="Pencarian tidak cocok"
              description="Ubah kata kunci pencarian atau atur ulang filter untuk melihat seluruh koneksi."
              action={
                <Link
                  href="/platform/mcp"
                  className={buttonVariants({ size: "sm", variant: "outline" })}
                >
                  {t("ui.atur-ulang-filter.a77c9603")}
                </Link>
              }
            />
          }
        />
      ) : (
        <PageState
          kind="empty"
          title="Belum ada koneksi MCP"
          description="Tambahkan koneksi untuk mulai menemukan tool layanan."
        />
      )}
    </div>
  );
}
