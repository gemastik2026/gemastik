import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { ToolMappingForm } from "@/components/mcp/tool-mapping-form";
import { ToolTable } from "@/components/mcp/tool-table";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getMcpConnectionDetail } from "@/lib/mcp/service";
import { discoverToolsAction, healthCheckAction, saveConnectionAction, saveToolMappingsAction, testToolAction } from "../actions";

function healthReason(metadata: unknown) {
  if (metadata && typeof metadata === "object" && "error" in metadata && typeof (metadata as { error?: unknown }).error === "string") {
    return (metadata as { error: string }).error;
  }
  return "Tidak ada alasan kegagalan yang dilaporkan.";
}

export default async function McpConnectionPage({ params }: { params: Promise<{ institutionSlug: string; connectionId: string }> }) {
  const { institutionSlug, connectionId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  if (!z.uuid().safeParse(connectionId).success) notFound();
  const detail = await getMcpConnectionDetail(membership.institutionId, connectionId);
  if (!detail) notFound();
  const { connection, tools, skills, mappings } = detail;
  return <div className="flex flex-col gap-6">
    <PageHeader title={connection.name} description="Periksa kesehatan, discovery, schema, pemetaan, dan hasil uji MCP." />
    <div className="flex flex-wrap gap-2">
      <form action={async () => { "use server"; await healthCheckAction(institutionSlug, connection.id); }}><Button type="submit" variant="outline">Periksa kesehatan</Button></form>
      <form action={async () => { "use server"; await discoverToolsAction(institutionSlug, connection.id); }}><Button type="submit">Jalankan discovery</Button></form>
    </div>
    <Card>
      <CardHeader><CardTitle>Detail koneksi</CardTitle><CardDescription>Kredensial hanya ditampilkan sebagai status penyimpanan.</CardDescription></CardHeader>
      <CardContent><dl className="grid gap-3 sm:grid-cols-2">
        <div><dt className="text-sm text-muted-foreground">Endpoint</dt><dd className="break-all">{connection.endpoint}</dd></div>
        <div><dt className="text-sm text-muted-foreground">Autentikasi</dt><dd>{connection.authType}</dd></div>
        <div><dt className="text-sm text-muted-foreground">Kredensial</dt><dd>{connection.credentialStored ? "Tersimpan" : "Belum diatur"}</dd></div>
        <div><dt className="text-sm text-muted-foreground">Status</dt><dd><StatusBadge status={connection.status} /></dd></div>
        <div><dt className="text-sm text-muted-foreground">Alasan kesehatan</dt><dd>{connection.status === "unhealthy" ? healthReason(connection.healthMetadata) : "—"}</dd></div>
        <div><dt className="text-sm text-muted-foreground">Revisi discovery</dt><dd>{connection.discoveryRevision}</dd></div>
      </dl></CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Edit koneksi</CardTitle><CardDescription>Token yang sudah disimpan tidak pernah dikirim kembali ke formulir.</CardDescription></CardHeader>
      <CardContent><ConnectionForm connection={connection} allowReferenceAdapter={process.env.NODE_ENV === "development"} onSubmit={saveConnectionAction.bind(null, institutionSlug)} /></CardContent>
    </Card>
    {tools.length ? <ToolTable tools={tools} skills={skills} mappings={mappings} onTest={testToolAction.bind(null, institutionSlug)} /> : <Empty><EmptyHeader><EmptyTitle>Belum ada tool aktif</EmptyTitle><EmptyDescription>Pastikan koneksi sehat, lalu jalankan discovery.</EmptyDescription></EmptyHeader></Empty>}
    {tools.length && skills.length ? <Card><CardHeader><CardTitle>Pemetaan tool ke skill</CardTitle><CardDescription>Tool mutasi selalu memerlukan konfirmasi eksplisit.</CardDescription></CardHeader><CardContent><ToolMappingForm skills={skills} tools={tools} mappings={mappings} onSubmit={saveToolMappingsAction.bind(null, institutionSlug, connection.id)} /></CardContent></Card> : null}
  </div>;
}
