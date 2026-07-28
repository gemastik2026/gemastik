import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { ConnectionDetailSections, ConnectionEditSection } from "@/components/mcp/connection-detail-sections";
import { ToolTable } from "@/components/mcp/tool-table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { platformScope } from "@/lib/resources/scope";
import { getDetail } from "@/lib/mcp/action-service";
import { discoverToolsAction, healthCheckAction, saveConnectionAction, setToolActiveAction, deleteConnectionAction, testToolAction } from "../actions";

export default async function PlatformMcpConnectionPage({ params }: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await params;
  await requirePlatformAdmin();
  const scope = platformScope();
  if (!z.uuid().safeParse(connectionId).success) notFound();
  const detail = await getDetail(scope, connectionId);
  if (!detail) notFound();
  const { connection, tools } = detail;
  return <div className="management-frame management-frame--start flex flex-col gap-4">
    <PageHeader title={connection.name} description="Periksa kesehatan, discovery, schema, pemetaan, dan hasil uji MCP." />
    <div className="flex flex-wrap gap-2">
      <form action={async () => { "use server"; await healthCheckAction(connection.id); }}><Button type="submit" variant="outline">Periksa kesehatan</Button></form>
      <form action={async () => { "use server"; await discoverToolsAction(connection.id); }}><Button type="submit">Jalankan discovery</Button></form>
      <AlertDialog>
        <AlertDialogTrigger render={<Button variant="destructive" />}>Hapus koneksi</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Hapus koneksi {connection.name}?</AlertDialogTitle><AlertDialogDescription>Koneksi dan {tools.length} tool terkait akan dihapus permanen. Tindakan ini tidak dapat dibatalkan.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Batal</AlertDialogCancel>
            <form action={async () => { "use server"; await deleteConnectionAction(connection.id); }}>
              <AlertDialogAction render={<Button type="submit" variant="destructive" />}>Hapus koneksi</AlertDialogAction>
            </form>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
    <ConnectionDetailSections connection={connection} />
    <ConnectionEditSection connection={connection}>
      <ConnectionForm connection={connection} allowReferenceAdapter={process.env.NODE_ENV === "development"} onSubmit={saveConnectionAction} />
    </ConnectionEditSection>
    {tools.length
      ? <ToolTable tools={tools} onSetActive={setToolActiveAction.bind(null, connection.id)} onTest={testToolAction} />
      : <PageState kind="empty" title="Belum ada tool aktif" description="Pastikan koneksi sehat, lalu jalankan discovery." />}
  </div>;
}
