import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import {
  ConnectionDetailSections,
  ConnectionEditSection,
  RemoteSkillSection,
} from "@/components/mcp/connection-detail-sections";
import { ToolTable } from "@/components/mcp/tool-table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { requirePlatformManagementContext } from "@/lib/auth/access";
import { paginationHref, parsePageParam } from "@/lib/management/pagination";
import { getDetail } from "@/lib/mcp/action-service";
import {
  discoverToolsAction,
  healthCheckAction,
  saveConnectionAction,
  setToolActiveAction,
  deleteConnectionAction,
  testToolAction,
} from "../actions";

export default async function PlatformMcpConnectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ connectionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ connectionId }, raw] = await Promise.all([params, searchParams]);
  const management = await requirePlatformManagementContext();
  if (!z.uuid().safeParse(connectionId).success) notFound();
  const detail = await getDetail(management, connectionId, { page: parsePageParam(raw.page) });
  if (!detail) notFound();
  const { connection, tools } = detail;
  const toolsPage = detail.toolsPage ?? {
    page: 1,
    pageSize: 25,
    totalItems: tools.length,
    totalPages: tools.length > 0 ? 1 : 0,
  };
  return (
    <div className="management-frame management-frame--start flex flex-col gap-4">
      <PageHeader
        title={connection.name}
        description="Periksa kesehatan, discovery, schema, pemetaan, dan hasil uji MCP."
      />
      <div className="flex flex-wrap gap-2">
        <form
          action={async () => {
            "use server";
            await healthCheckAction(connection.id);
          }}
        >
          <Button type="submit" variant="outline">
            Periksa kesehatan
          </Button>
        </form>
        <form
          action={async () => {
            "use server";
            await discoverToolsAction(connection.id);
          }}
        >
          <Button type="submit">Jalankan discovery</Button>
        </form>
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="destructive" />}>
            Hapus koneksi
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Hapus koneksi {connection.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Koneksi dan {toolsPage.totalItems} tool terkait akan dihapus permanen. Tindakan ini
                tidak dapat dibatalkan.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Batal</AlertDialogCancel>
              <form
                action={async () => {
                  "use server";
                  await deleteConnectionAction(connection.id);
                }}
              >
                <AlertDialogAction render={<Button type="submit" variant="destructive" />}>
                  Hapus koneksi
                </AlertDialogAction>
              </form>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      <ConnectionDetailSections connection={connection} />
      <RemoteSkillSection skills={detail.skills ?? []} catalogBasePath="/platform/skills" />
      <ConnectionEditSection>
        <ConnectionForm
          connection={connection}
          allowReferenceAdapter={process.env.NODE_ENV === "development"}
          onSubmit={saveConnectionAction}
        />
      </ConnectionEditSection>
      {tools.length ? (
        <>
          <ToolTable
            tools={tools}
            onSetActive={setToolActiveAction.bind(null, connection.id)}
            onTest={testToolAction}
          />
          <NumberedPagination
            page={toolsPage.page}
            pageSize={toolsPage.pageSize}
            totalItems={toolsPage.totalItems}
            hrefForPage={(page) =>
              paginationHref(`/platform/mcp/${connection.id}`, {}, "page", page)
            }
          />
        </>
      ) : (
        <PageState
          kind="empty"
          title="Belum ada tool aktif"
          description="Pastikan koneksi sehat, lalu jalankan discovery."
        />
      )}
    </div>
  );
}
