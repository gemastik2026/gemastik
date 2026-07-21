import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { ConnectionForm } from "@/components/mcp/connection-form";
import { ConnectionDetailSections, ConnectionEditSection } from "@/components/mcp/connection-detail-sections";
import { ToolMappingForm } from "@/components/mcp/tool-mapping-form";
import { ToolTable } from "@/components/mcp/tool-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getMcpConnectionDetail } from "@/lib/mcp/service";
import { discoverToolsAction, healthCheckAction, saveConnectionAction, saveToolMappingsAction, testToolAction } from "../actions";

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
    <ConnectionDetailSections connection={connection} />
    <ConnectionEditSection connection={connection}>
      <ConnectionForm connection={connection} allowReferenceAdapter={process.env.NODE_ENV === "development"} onSubmit={saveConnectionAction.bind(null, institutionSlug)} />
    </ConnectionEditSection>
    {tools.length ? <ToolTable tools={tools} skills={skills} mappings={mappings} onTest={testToolAction.bind(null, institutionSlug)} /> : <PageState kind="empty" title="Belum ada tool aktif" description="Pastikan koneksi sehat, lalu jalankan discovery." />}
    {tools.length && skills.length ? <Card><CardHeader><CardTitle>Pemetaan tool ke skill</CardTitle><CardDescription>Tool mutasi selalu memerlukan konfirmasi eksplisit.</CardDescription></CardHeader><CardContent><ToolMappingForm skills={skills} tools={tools} mappings={mappings} onSubmit={saveToolMappingsAction.bind(null, institutionSlug, connection.id)} /></CardContent></Card> : null}
  </div>;
}
