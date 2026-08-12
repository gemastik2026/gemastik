import Link from "next/link";
import { ArrowRight, Bot, Database, Landmark, PlugZap } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { DashboardMetric, PlatformDashboardData } from "@/lib/platform/dashboard";

function metric(value: DashboardMetric) {
  return value === null ? "—" : value.toLocaleString("id-ID");
}

function MetricCard({
  title,
  description,
  value,
  detail,
  href,
  icon: Icon,
}: {
  title: string;
  description: string;
  value: DashboardMetric;
  detail: string;
  href: string;
  icon: typeof Landmark;
}) {
  return (
    <Card className="min-h-48 transition-colors hover:border-[#1868db]">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription className="mt-1">{description}</CardDescription>
          </div>
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-[#e9f2fe] text-[#1868db]">
            <Icon aria-hidden="true" className="size-5" />
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-between gap-6">
        <div>
          <p className="text-4xl font-semibold tracking-tight text-[#1c2b42]">{metric(value)}</p>
          <p className="mt-1 text-sm text-muted-foreground">{detail}</p>
        </div>
        <Button variant="link" className="w-fit p-0" render={<Link href={href} />}>
          Kelola <ArrowRight aria-hidden="true" />
        </Button>
      </CardContent>
    </Card>
  );
}

export function PlatformDashboard({ data }: { data: PlatformDashboardData }) {
  return (
    <div className="management-frame management-frame--wide flex flex-col gap-8">
      <PageHeader
        title="Ringkasan platform"
        description="Pantau seluruh resource lintas instansi dan buka area pengelolaan superadmin dari satu tempat."
        status={<span className="text-sm text-muted-foreground">Diperbarui {new Date(data.generatedAt).toLocaleString("id-ID")}</span>}
      />

      <section aria-labelledby="platform-resource-heading" className="flex flex-col gap-4">
        <div>
          <h2 id="platform-resource-heading" className="text-xl">Resource terkelola</h2>
          <p className="mt-1 text-sm text-muted-foreground">Platform dapat mengelola resource milik Platform maupun instansi aktif.</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <MetricCard title="Instansi" description="Tenant dan akses admin" value={data.institutions.total} detail={`${metric(data.institutions.active)} aktif · ${metric(data.institutions.inactive)} nonaktif`} href="/platform/institutions" icon={Landmark} />
          <MetricCard title="Skills" description="Skill Agent lintas owner" value={data.skills.total} detail={`${metric(data.skills.published)} dipublikasikan`} href="/platform/skills" icon={Bot} />
          <MetricCard title="Knowledge" description="Sumber pengetahuan" value={data.knowledge.total} detail={`${metric(data.knowledge.serving)} sedang melayani runtime`} href="/platform/knowledge" icon={Database} />
          <MetricCard title="Integrasi MCP" description="Koneksi layanan eksternal" value={data.mcp.total} detail={`${metric(data.mcp.healthy)} sehat · ${metric(data.mcp.attention)} perlu perhatian`} href="/platform/mcp" icon={PlugZap} />
        </div>
      </section>

      <section aria-labelledby="platform-action-heading" className="rounded-[20px] bg-[#1c2b42] p-6 text-white md:p-8">
        <h2 id="platform-action-heading" className="text-xl text-white">Pusat kendali Platform</h2>
        <p className="mt-2 max-w-2xl text-sm text-white/75">Pilih owner saat membuat resource baru. Resource instansi nonaktif tetap terlihat untuk audit, tetapi tidak dapat menerima resource baru atau dipublikasikan.</p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button className="bg-[#1868db] text-white hover:bg-[#1558bc]" render={<Link href="/platform/institutions" />}>Kelola instansi</Button>
          <Button variant="outline" className="border-white/35 bg-transparent text-white hover:bg-white/10 hover:text-white" render={<Link href="/platform/health" />}>Lihat kesehatan platform</Button>
        </div>
      </section>
    </div>
  );
}
