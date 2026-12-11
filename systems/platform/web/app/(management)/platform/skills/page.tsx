import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { SkillCatalog } from "@/components/mcp/skill-catalog";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { getMcpCatalogPage } from "@/lib/mcp/catalog";
import { getMcpOwnerFilterOptions } from "@/lib/mcp/queries";
import { PLATFORM_PAGE_SIZE, parsePageParam } from "@/lib/management/pagination";
import { readSearchParam } from "@/lib/management/query";
import { parseResourceOwnerFilter } from "@/lib/resources/management-context";

function parseCatalogStatus(value: string | string[] | undefined): "active" | "all" {
  const normalized = Array.isArray(value) ? value[0] : value;
  return normalized === "all" ? "all" : "active";
}

export default async function PlatformSkillsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const management = await requirePlatformManagementContext();
  const raw = await searchParams;
  const ownerFilter = parseResourceOwnerFilter(raw.owner);
  const ownerFilterValue =
    ownerFilter.kind === "all"
      ? undefined
      : ownerFilter.kind === "platform"
        ? "platform"
        : ownerFilter.institutionId;
  const search = readSearchParam(raw.search)?.slice(0, 120);
  const status = parseCatalogStatus(raw.status);
  const page = parsePageParam(raw.page);

  const [catalog, ownerOptions] = await Promise.all([
    getMcpCatalogPage({
      management,
      ownerFilter,
      search,
      status,
      page,
      pageSize: PLATFORM_PAGE_SIZE,
    }),
    getMcpOwnerFilterOptions(management),
  ]);

  return (
    <div className="management-frame--wide flex flex-col gap-6">
      <PageHeader
        title="Katalog Skill MCP"
        description="Skill aktif dari hasil discovery MCP. Isi panduan dan referensi dikelola pemilik layanan di server MCP."
      />
      {catalog.items.length ? (
        <SkillCatalog
          items={catalog.items}
          catalogBasePath="/platform/skills"
          connectionsBasePath="/platform/mcp"
          pathname="/platform/skills"
          ownerFilter={ownerFilterValue}
          ownerOptions={ownerOptions.map((option) => ({
            value: option.owner.institutionId ?? "",
            label: `${String(option.owner.institutionName ?? option.owner.institutionSlug)} · ${
              option.owner.institutionStatus === "active" ? "Aktif" : "Tidak aktif"
            }`,
          }))}
          searchValue={search}
          statusValue={status}
          pagination={catalog}
        />
      ) : catalog.filtered ? (
        <PageState
          kind="filtered-empty"
          title="Pencarian tidak cocok"
          description="Coba ubah kata kunci pencarian atau atur ulang filter pemilik."
        />
      ) : (
        <PageState
          kind="empty"
          title="Belum ada Skill MCP"
          description="Jalankan discovery pada koneksi MCP untuk mengisi katalog Skill."
        />
      )}
    </div>
  );
}
