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
import { PublicationControls } from "@/components/mcp/publication-controls";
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
  setPublicationAction,
  setToolActiveAction,
  deleteConnectionAction,
  testToolAction,
} from "../actions";
import { t } from "@/lib/i18n";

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
  const detail = await getDetail(management, connectionId, { page: parsePageParam(raw["page"]) });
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
            {t("ui.periksa-kesehatan.f23d8478")}
          </Button>
        </form>
        <form
          action={async () => {
            "use server";
            await discoverToolsAction(connection.id);
          }}
        >
          <Button type="submit">{t("ui.jalankan-discovery.62902b67")}</Button>
        </form>
        <PublicationControls
          isPublished={Boolean(connection.publication?.isPublished)}
          publishedRevision={connection.publication?.publishedRevision ?? null}
          discoveryRevision={connection.discoveryRevision}
          hasActiveTools={(connection.counts?.activeTools ?? 0) > 0}
          onPublish={async () => {
            "use server";
            return setPublicationAction(connection.id, true, connection.discoveryRevision);
          }}
          onUnpublish={async () => {
            "use server";
            return setPublicationAction(
              connection.id,
              false,
              connection.discoveryRevision,
              connection.publication?.publishedRevision ?? undefined,
            );
          }}
        />
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="destructive" />}>
            {t("ui.hapus-koneksi.1e66bd44")}
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t("ui.hapus-koneksi.6d1ec618")}
                {connection.name}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t("ui.koneksi-dan.9a330d60")}
                {toolsPage.totalItems} tool terkait akan dihapus permanen. Tindakan ini tidak dapat
                dibatalkan.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("ui.batal.1433539c")}</AlertDialogCancel>
              <form
                action={async () => {
                  "use server";
                  await deleteConnectionAction(connection.id);
                }}
              >
                <AlertDialogAction type="submit" variant="destructive">
                  {t("ui.hapus-koneksi.1e66bd44")}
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
          ownerName={connection.owner.institutionName ?? "Platform"}
          onSubmit={saveConnectionAction}
        />
      </ConnectionEditSection>
      {tools.length ? (
        <>
          <ToolTable
            tools={tools}
            connectionId={connection.id}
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
