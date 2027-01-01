import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { McpCollection } from "@/components/mcp/mcp-collection";
import { McpTabs } from "@/components/mcp/mcp-tabs";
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
import { requireInstitutionAdmin, requireInstitutionManagementContext } from "@/lib/auth/access";
import { getMcpConnectionPage, parseMcpCollectionQuery } from "@/lib/mcp/queries";
import { saveConnectionAction } from "./actions";
import { t } from "@/lib/i18n";

export default async function McpConnectionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { institutionSlug } = await params;
  const raw = await searchParams;
  const management = await requireInstitutionManagementContext(institutionSlug);
  const institution = await requireInstitutionAdmin(institutionSlug);
  const query = parseMcpCollectionQuery(raw);
  const page = await getMcpConnectionPage({
    management,
    ownerFilter: { kind: "institution", institutionId: management.scope.institutionId },
    query,
  });
  const addAction = (
    <Dialog defaultOpen={raw["add"] === "1"}>
      <DialogTrigger render={<Button />}>{t("ui.tambah-koneksi.d3eb99d9")}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("ui.tambah-koneksi-mcp.69e5ef01")}</DialogTitle>
          <DialogDescription>{t("ui.daftarkan-endpoint-mcp-dan-simpa.1d3cce32")}</DialogDescription>
        </DialogHeader>
        <ConnectionForm
          allowReferenceAdapter={process.env.NODE_ENV === "development"}
          institutionName={institution.membership.institutionName}
          onSubmit={saveConnectionAction.bind(null, institutionSlug)}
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
      <McpTabs institutionSlug={institutionSlug} />
      {page.items.length || page.filtered ? (
        <McpCollection
          page={page}
          basePath={`/workspace/${institutionSlug}/mcp`}
          search={query.search}
          health={query.health}
          empty={
            <PageState
              kind="filtered-empty"
              title="Pencarian tidak cocok"
              description="Ubah kata kunci pencarian atau atur ulang filter untuk melihat seluruh koneksi."
              action={
                <Link
                  href={`/workspace/${institutionSlug}/mcp`}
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
