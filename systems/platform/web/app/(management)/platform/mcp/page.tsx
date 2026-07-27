import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { McpCollection } from "@/components/mcp/mcp-collection";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { platformScope } from "@/lib/resources/scope";
import { getPage } from "@/lib/mcp/action-service";
import { parseMcpCollectionQuery } from "@/lib/mcp/queries";
import { saveConnectionAction } from "./actions";

export default async function PlatformMcpConnectionsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePlatformAdmin();
  const raw = await searchParams;
  const scope = platformScope();
  const query = parseMcpCollectionQuery(raw);
  const page = await getPage(scope, query);
  const addAction = <Dialog>
    <DialogTrigger render={<Button />}>Tambah koneksi</DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Tambah koneksi MCP</DialogTitle><DialogDescription>Daftarkan endpoint MCP dan simpan kredensial secara write-only.</DialogDescription></DialogHeader>
      <ConnectionForm allowReferenceAdapter={process.env.NODE_ENV === "development"} onSubmit={saveConnectionAction} />
    </DialogContent>
  </Dialog>;
  return <div className="flex flex-col gap-6">
    <PageHeader title="Integrasi MCP" description="Hubungkan layanan, temukan tool, petakan ke skill, dan uji secara transparan." action={addAction} />
    {page.items.length
      ? <McpCollection page={page} basePath="/platform/mcp" search={query.search} health={query.health} />
      : page.filtered
        ? <PageState kind="filtered-empty" title="Pencarian tidak cocok" description="Coba ubah kata kunci pencarian atau atur ulang filter." />
        : <PageState kind="empty" title="Belum ada koneksi MCP" description="Tambahkan koneksi untuk mulai menemukan tool layanan." />}
  </div>;
}
