import { AlertCircle, CheckCircle2, CircleHelp } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { PlatformHealth } from "@/lib/health/types";

function Icon({ healthy }: { healthy: boolean | null }) {
  return healthy === true ? (
    <CheckCircle2 aria-hidden="true" className="size-5" />
  ) : healthy === false ? (
    <AlertCircle aria-hidden="true" className="size-5" />
  ) : (
    <CircleHelp aria-hidden="true" className="size-5" />
  );
}
function HealthCard({
  title,
  description,
  status,
  healthy,
  children,
  checkedAt,
}: {
  title: string;
  description: string;
  status: string;
  healthy: boolean | null;
  children: React.ReactNode;
  checkedAt: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Icon healthy={healthy} />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <strong>Status: {status}</strong>
        {children}
      </CardContent>
      <CardFooter>Terakhir diperiksa: {new Date(checkedAt).toLocaleString("id-ID")}</CardFooter>
    </Card>
  );
}
function Counts({ counts }: { counts: Record<string, number> }) {
  return (
    <dl className="flex flex-wrap gap-4">
      {Object.entries(counts).map(([key, value]) => (
        <div key={key}>
          <dt className="text-muted-foreground">{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function knowledgeAlert(knowledgeWorker: PlatformHealth["knowledgeWorker"]) {
  if (knowledgeWorker.status === "stale") {
    return knowledgeWorker.counts.pending > 0
      ? "Job tertunda tidak diperbarui selama lima menit."
      : "Lease job processing sudah kedaluwarsa dan perlu diambil ulang worker.";
  }
  if (knowledgeWorker.status === "failing") {
    return knowledgeWorker.counts.failed > 0
      ? "Ada job knowledge yang gagal dalam lima menit terakhir."
      : "Metadata job tidak dapat diperiksa.";
  }
  return null;
}

export function HealthCards({ health }: { health: PlatformHealth }) {
  const aiHealthy = health.ai.status === "healthy";
  const knowledgeWorkerAlert = knowledgeAlert(health.knowledgeWorker);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <HealthCard
        title="Supabase"
        description="Ketersediaan query metadata platform."
        status={health.supabase.status === "healthy" ? "Sehat" : "Tidak tersedia"}
        healthy={health.supabase.status === "healthy"}
        checkedAt={health.checkedAt}
      >
        <p>Latensi: {health.supabase.latencyMs} ms</p>
        {health.supabase.code ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>Query gagal</AlertTitle>
            <AlertDescription>Kode: {health.supabase.code}</AlertDescription>
          </Alert>
        ) : null}
      </HealthCard>
      <HealthCard
        title="AI"
        description="Kesiapan layanan dan model AI."
        status={aiHealthy ? "Sehat" : "Bermasalah"}
        healthy={aiHealthy}
        checkedAt={health.checkedAt}
      >
        {!aiHealthy ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>Pemeriksaan AI gagal</AlertTitle>
            <AlertDescription>Status: {health.ai.status}</AlertDescription>
          </Alert>
        ) : (
          <p>Model wajib tersedia.</p>
        )}
      </HealthCard>
      <HealthCard
        title="Knowledge worker"
        description="Umur pembaruan job dan jumlah berdasarkan status."
        status={
          health.knowledgeWorker.status === "healthy"
            ? "Sehat"
            : health.knowledgeWorker.status === "stale"
              ? "Terlambat"
              : "Gagal"
        }
        healthy={health.knowledgeWorker.status === "healthy"}
        checkedAt={health.checkedAt}
      >
        <Counts counts={health.knowledgeWorker.counts} />
        {knowledgeWorkerAlert ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>Worker perlu diperiksa</AlertTitle>
            <AlertDescription>{knowledgeWorkerAlert}</AlertDescription>
          </Alert>
        ) : null}
      </HealthCard>
      <HealthCard
        title="MCP"
        description="Jumlah koneksi berdasarkan status kesehatan."
        status={
          health.mcp.status === "healthy"
            ? "Sehat"
            : health.mcp.status === "degraded"
              ? "Terdegradasi"
              : "Tidak diketahui"
        }
        healthy={health.mcp.status === "unknown" ? null : health.mcp.status === "healthy"}
        checkedAt={health.checkedAt}
      >
        <Counts counts={health.mcp.counts} />
        {health.mcp.status !== "healthy" ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>Koneksi perlu diperiksa</AlertTitle>
            <AlertDescription>
              {health.mcp.status === "degraded"
                ? "Satu atau lebih koneksi tidak sehat."
                : "Status koneksi belum tersedia."}
            </AlertDescription>
          </Alert>
        ) : null}
      </HealthCard>
    </div>
  );
}
