import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { McpTabs } from "@/components/mcp/mcp-tabs";
import { SkillCatalog } from "@/components/mcp/skill-catalog";
import { requireInstitutionManagementContext } from "@/lib/auth/access";
import { getMcpCatalogPage } from "@/lib/mcp/catalog";
import type { McpCatalogPage } from "@/lib/mcp/catalog";
import { PLATFORM_PAGE_SIZE, parsePageParam } from "@/lib/management/pagination";
import { readSearchParam } from "@/lib/management/query";

function parseCatalogStatus(value: string | string[] | undefined): "active" | "all" {
  const normalized = Array.isArray(value) ? value[0] : value;
  return normalized === "all" ? "all" : "active";
}

export default async function WorkspaceSkillsPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionSlug }, raw] = await Promise.all([params, searchParams]);
  const management = await requireInstitutionManagementContext(institutionSlug);
  const search = readSearchParam(raw.search)?.slice(0, 120);
  const status = parseCatalogStatus(raw.status);
  const page = parsePageParam(raw.page);
  const basePath = `/workspace/${institutionSlug}/skills`;
  let catalog: McpCatalogPage;
  try {
    catalog = await getMcpCatalogPage({
      management,
      ownerFilter: { kind: "institution", institutionId: management.scope.institutionId },
      search,
      status,
      page,
      pageSize: PLATFORM_PAGE_SIZE,
    });
  } catch {
    notFound();
  }
  return (
    <div className="management-frame--wide flex flex-col gap-6">
      <PageHeader
        title="Katalog Skill MCP"
        description="Skill aktif dari hasil discovery MCP instansi. Panduan dan referensi dikelola pemilik layanan di server MCP."
      />
      <McpTabs institutionSlug={institutionSlug} />
      {catalog.items.length ? (
        <SkillCatalog
          items={catalog.items}
          catalogBasePath={basePath}
          connectionsBasePath={`/workspace/${institutionSlug}/mcp`}
          pathname={basePath}
          searchValue={search}
          statusValue={status}
          pagination={catalog}
        />
      ) : catalog.filtered ? (
        <PageState
          kind="filtered-empty"
          title="Pencarian tidak cocok"
          description="Coba ubah kata kunci pencarian."
        />
      ) : (
        <PageState
          kind="empty"
          title="Belum ada Skill MCP"
          description="Jalankan discovery pada koneksi MCP instansi untuk mengisi katalog Skill."
        />
      )}
    </div>
  );
}
