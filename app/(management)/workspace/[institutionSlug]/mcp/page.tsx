import { PageHeader } from "@/components/admin/page-header";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { ConnectionTable } from "@/components/mcp/connection-table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getMcpConnections } from "@/lib/mcp/service";
import { saveConnectionAction } from "./actions";

export default async function McpConnectionsPage({ params }: { params: Promise<{ institutionSlug: string }> }) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const connections = await getMcpConnections(membership.institutionId);
  const addAction = <Dialog>
    <DialogTrigger render={<Button />}>Tambah koneksi</DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Tambah koneksi MCP</DialogTitle><DialogDescription>Daftarkan endpoint MCP dan simpan kredensial secara write-only.</DialogDescription></DialogHeader>
      <ConnectionForm allowReferenceAdapter={process.env.NODE_ENV === "development"} onSubmit={saveConnectionAction.bind(null, institutionSlug)} />
    </DialogContent>
  </Dialog>;
  return <div className="flex flex-col gap-6">
    <PageHeader title="Integrasi MCP" description="Hubungkan layanan, temukan tool, petakan ke skill, dan uji secara transparan." action={addAction} />
    {connections.length ? <ConnectionTable connections={connections} institutionSlug={institutionSlug} /> : <Empty><EmptyHeader><EmptyTitle>Belum ada koneksi MCP</EmptyTitle><EmptyDescription>Tambahkan koneksi untuk mulai menemukan tool layanan.</EmptyDescription></EmptyHeader></Empty>}
  </div>;
}
