import Link from "next/link";
import { AlertTriangle, ArrowRight, Bot, Database, PlugZap } from "lucide-react";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { WorkspaceOverviewViewModel } from "@/lib/workspace/overview";

function CountCard({ title, values, icon: Icon }: { title: string; values: Array<[string, number]>; icon: typeof Bot }) {
  return <Card><CardHeader><CardTitle className="flex items-center gap-2"><Icon aria-hidden="true" />{title}</CardTitle></CardHeader><CardContent><dl className="grid grid-cols-2 gap-3">{values.map(([label, count]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="text-xl font-medium">{count}</dd></div>)}</dl></CardContent></Card>;
}

export function WorkspaceOverview({ view }: { view: WorkspaceOverviewViewModel }) {
  return <div className="management-frame--wide management-section-flow">
    {view.mode === "onboarding" ? <section aria-labelledby="onboarding-title" className="management-frame flex flex-col gap-4">
      <div><p className="text-sm text-muted-foreground">Selamat datang di {view.institutionName}</p><h2 id="onboarding-title" className="text-2xl">Siapkan operasi pertama</h2></div>
      <p>{view.progress.completed} dari {view.progress.total} prasyarat nyata telah selesai. Tidak ada persentase estimasi.</p>
      {view.nextAction ? <Button className="self-start" render={<Link href={view.nextAction.href} />}>{view.nextAction.label}<ArrowRight aria-hidden="true" /></Button> : null}
      <ul className="grid gap-2">{view.blockers.map((blocker) => <li key={blocker.href}><Link className="flex items-center gap-2 text-primary hover:underline" href={blocker.href}><AlertTriangle aria-hidden="true" className="size-4" />{blocker.label}</Link></li>)}</ul>
    </section> : <section aria-labelledby="operations-title" className="management-frame flex flex-col gap-4">
      <div><p className="text-sm text-muted-foreground">{view.institutionName}</p><h2 id="operations-title" className="text-2xl">Pusat operasi</h2></div>
      {view.blockers.length ? <div className="rounded-[20px] border border-border p-4"><strong>Perlu tindakan</strong><ul className="mt-2 grid gap-2">{view.blockers.map((blocker) => <li key={blocker.href}><Link className="text-primary hover:underline" href={blocker.href}>{blocker.label}</Link></li>)}</ul></div> : <StatusBadge status="healthy" />}
    </section>}
    <section aria-label="Ringkasan status" className="management-card-grid md:grid-cols-2 xl:grid-cols-3">
      <CountCard title="Agent" icon={Bot} values={[["Draft", view.agentCounts.draft], ["Dipublikasikan", view.agentCounts.published]]} />
      <CountCard title="Knowledge" icon={Database} values={[["Siap", view.knowledgeCounts.ready], ["Diproses", view.knowledgeCounts.processing], ["Gagal", view.knowledgeCounts.failed]]} />
      <CountCard title="MCP" icon={PlugZap} values={[["Sehat", view.connectionCounts.healthy], ["Terdegradasi", view.connectionCounts.degraded], ["Tidak pasti", view.connectionCounts.unknown]]} />
    </section>
    <section aria-labelledby="active-versions-title" className="management-frame"><h2 id="active-versions-title" className="text-xl">Versi aktif per agent</h2><div className="mt-4 grid gap-3">{view.activeVersions.map((version) => <Card key={version.agentId} size="sm"><CardHeader><CardTitle>{version.agentName}</CardTitle><CardDescription>Versi {version.versionNumber}</CardDescription></CardHeader></Card>)}</div></section>
    <section aria-labelledby="activity-title" className="management-frame"><h2 id="activity-title" className="text-xl">Aktivitas terbaru</h2><ol className="mt-4 grid gap-3">{view.activity.map((event) => <li key={event.id} className="rounded-[20px] border border-border p-4"><div className="flex flex-wrap items-center gap-2"><strong>{event.action}</strong><StatusBadge status={event.result} /></div><p className="text-sm text-muted-foreground">{event.objectType} · <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString("id-ID")}</time></p></li>)}</ol></section>
  </div>;
}
