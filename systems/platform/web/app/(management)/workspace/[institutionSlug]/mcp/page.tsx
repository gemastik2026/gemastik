import Link from "next/link";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { McpCollection } from "@/components/mcp/mcp-collection";
import { McpTabs } from "@/components/mcp/mcp-tabs";
import { Button, buttonVariants } from "@/components/ui/button";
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
      <DialogTrigger render={<Button />}>Tambah koneksi</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tambah koneksi MCP</DialogTitle>
          <DialogDescription>
            Daftarkan endpoint MCP dan simpan kredensial secara write-only.
          </DialogDescription>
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
                  Atur ulang filter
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
