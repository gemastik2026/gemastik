import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import {
  ConnectionDetailSections,
  ConnectionEditSection,
  RemoteSkillSection,
} from "@/components/mcp/connection-detail-sections";
import { McpTabs } from "@/components/mcp/mcp-tabs";
import { PublicationControls } from "@/components/mcp/publication-controls";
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
import { Button, buttonVariants } from "@/components/ui/button";
import { requireInstitutionAdmin, requireInstitutionManagementContext } from "@/lib/auth/access";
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

export default async function McpConnectionPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; connectionId: string }>;
}) {
  const { institutionSlug, connectionId } = await params;
  const management = await requireInstitutionManagementContext(institutionSlug);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  if (!z.uuid().safeParse(connectionId).success) notFound();
  const detail = await getDetail(management, connectionId);
  if (!detail) notFound();
  const { connection, tools } = detail;
  return (
    <div className="management-frame management-frame--start flex flex-col gap-4">
      <PageHeader
        title={connection.name}
        description="Periksa kesehatan, discovery, schema, pemetaan, dan hasil uji MCP."
      />
      <McpTabs institutionSlug={institutionSlug} />
      <div className="flex flex-wrap gap-2">
        <Link
          className={buttonVariants({ variant: "ghost" })}
          href={`/workspace/${institutionSlug}/mcp`}
        >
          Kembali ke daftar koneksi
        </Link>
        <form
          action={async () => {
            "use server";
            await healthCheckAction(institutionSlug, connection.id);
          }}
        >
          <Button type="submit" variant="outline">
            Periksa kesehatan
          </Button>
        </form>
        <form
          action={async () => {
            "use server";
            await discoverToolsAction(institutionSlug, connection.id);
          }}
        >
          <Button type="submit">Jalankan discovery</Button>
        </form>
        {
          <PublicationControls
            isPublished={Boolean(connection.publication?.isPublished)}
            publishedRevision={connection.publication?.publishedRevision ?? null}
            discoveryRevision={connection.discoveryRevision}
            hasActiveTools={(connection.counts?.activeTools ?? 0) > 0}
            onPublish={async () => {
              "use server";
              return setPublicationAction(
                institutionSlug,
                connection.id,
                true,
                connection.discoveryRevision,
              );
            }}
            onUnpublish={async () => {
              "use server";
              return setPublicationAction(
                institutionSlug,
                connection.id,
                false,
                connection.discoveryRevision,
                connection.publication?.publishedRevision ?? undefined,
              );
            }}
          />
        }
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="destructive" />}>
            Hapus koneksi
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Hapus koneksi {connection.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Koneksi dan {tools.length} tool terkait akan dihapus permanen. Tindakan ini tidak
                dapat dibatalkan.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Batal</AlertDialogCancel>
              <form
                action={async () => {
                  "use server";
                  await deleteConnectionAction(institutionSlug, connection.id);
                }}
              >
                <AlertDialogAction type="submit" variant="destructive">
                  Hapus koneksi
                </AlertDialogAction>
              </form>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      <ConnectionDetailSections connection={connection} />
      <RemoteSkillSection
        skills={detail.skills ?? []}
        catalogBasePath={`/workspace/${institutionSlug}/skills`}
      />
      <ConnectionEditSection>
        <ConnectionForm
          connection={connection}
          allowReferenceAdapter={process.env.NODE_ENV === "development"}
          institutionName={membership.institutionName}
          ownerName={membership.institutionName}
          onSubmit={saveConnectionAction.bind(null, institutionSlug)}
        />
      </ConnectionEditSection>
      {tools.length ? (
        <ToolTable
          tools={tools}
          connectionId={connection.id}
          onSetActive={setToolActiveAction.bind(null, institutionSlug, connection.id)}
          onTest={testToolAction.bind(null, institutionSlug)}
        />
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
