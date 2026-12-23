import { z } from "zod";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Eye,
  FileText,
  MessageSquareWarning,
  RefreshCcw,
  Timer,
  XCircle,
} from "lucide-react";
import { apiFetch, formatDate } from "@/lib/api";
import {
  dashboardActivityPointSchema,
  dashboardPerformanceSchema,
  dashboardStatsSchema,
  applicationSummarySchema,
} from "@/lib/schemas";
import { formatDuration } from "@/lib/duration";
import type {
  ApplicationSummary,
  DashboardActivityPoint,
  DashboardPerformance,
  DashboardStats,
  ServicePerformance,
} from "@/types/api";
import { PageHeader } from "@/components/admin/page-header";
import { useQueueSummaryOptional } from "@/contexts/queue-summary-context";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import StatusBadge from "@/components/StatusBadge";
import { t } from "@/lib/i18n";

const emptyStats: DashboardStats = {
  total: 0,
  pending: 0,
  in_progress: 0,
  approved: 0,
  rejected: 0,
  objections_total: 0,
  objections_pending: 0,
  objections_in_progress: 0,
  objections_responded: 0,
};

const metricCards = [
  {
    key: "total",
    title: "Total Permohonan",
    description: "Seluruh permohonan masuk",
    icon: FileText,
    iconClassName: "bg-primary/10 text-primary",
  },
  {
    key: "pending",
    title: "Permohonan Menunggu",
    description: "Perlu segera ditindaklanjuti",
    icon: Clock3,
    iconClassName: "bg-muted text-muted-foreground",
  },
  {
    key: "in_progress",
    title: "Permohonan Sedang Diproses",
    description: "Sudah mulai ditangani petugas",
    icon: Timer,
    iconClassName: "bg-accent text-primary",
  },
  {
    key: "approved",
    title: "Permohonan Disetujui",
    description: "Permohonan selesai disetujui",
    icon: CheckCircle2,
    iconClassName: "bg-primary/10 text-primary",
  },
  {
    key: "rejected",
    title: "Permohonan Ditolak",
    description: "Permohonan selesai ditolak",
    icon: XCircle,
    iconClassName: "bg-destructive/10 text-destructive",
  },
  {
    key: "objections_total",
    title: "Total Keberatan",
    description: "Seluruh keberatan masuk",
    icon: MessageSquareWarning,
    iconClassName: "bg-primary/10 text-primary",
  },
  {
    key: "objections_pending",
    title: "Keberatan Menunggu",
    description: "Perlu tanggapan Atasan PPID",
    icon: Clock3,
    iconClassName: "bg-muted text-muted-foreground",
  },
  {
    key: "objections_in_progress",
    title: "Keberatan Sedang Diproses",
    description: "Sudah mulai ditangani Atasan PPID",
    icon: Timer,
    iconClassName: "bg-accent text-primary",
  },
  {
    key: "objections_responded",
    title: "Keberatan Ditanggapi",
    description: "Keberatan selesai ditanggapi",
    icon: CheckCircle2,
    iconClassName: "bg-primary/10 text-primary",
  },
] as const satisfies Array<{
  key: keyof DashboardStats;
  title: string;
  description: string;
  icon: React.ComponentType<React.ComponentProps<"svg">>;
  iconClassName: string;
}>;

const distributionMeta = [
  {
    name: "Menunggu",
    key: "pending",
    color: "var(--muted-foreground)",
    badgeClassName: "bg-transparent text-muted-foreground",
  },
  {
    name: "Sedang Diproses",
    key: "in_progress",
    color: "var(--chart-2)",
    badgeClassName: "bg-accent text-primary",
  },
  {
    name: "Disetujui",
    key: "approved",
    color: "var(--primary)",
    badgeClassName: "bg-primary/10 text-primary",
  },
  {
    name: "Ditolak",
    key: "rejected",
    color: "var(--destructive)",
    badgeClassName: "bg-destructive/10 text-destructive",
  },
] as const satisfies Array<{
  name: string;
  key: keyof Pick<DashboardStats, "pending" | "in_progress" | "approved" | "rejected">;
  color: string;
  badgeClassName: string;
}>;

function PriorityQueueLinks({
  loading,
  stats,
}: {
  loading: boolean;
  stats: DashboardStats | null;
}) {
  const items = [
    {
      label: "Permohonan menunggu",
      description: "Belum mulai diproses",
      value: stats?.pending,
      to: "/admin/permohonan/antrian?status=pending&sort=oldest",
      icon: ClipboardList,
    },
    {
      label: "Permohonan sedang diproses",
      description: "Sudah mulai ditangani petugas",
      value: stats?.in_progress,
      to: "/admin/permohonan/antrian?status=in_progress&sort=oldest",
      icon: Timer,
    },
    {
      label: "Keberatan menunggu",
      description: "Belum mulai ditanggapi",
      value: stats?.objections_pending,
      to: "/admin/keberatan/antrian?status=pending&sort=oldest",
      icon: MessageSquareWarning,
    },
    {
      label: "Keberatan sedang diproses",
      description: "Sudah mulai ditangani Atasan PPID",
      value: stats?.objections_in_progress,
      to: "/admin/keberatan/antrian?status=in_progress&sort=oldest",
      icon: Timer,
    },
  ] as const;

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-busy={loading}>
      {items.map(({ label, description, value, to, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          className="group flex items-center gap-4 rounded-lg border border-border bg-card p-4 transition-colors hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:p-5"
          aria-label={
            value === undefined
              ? `${label}. ${description}`
              : `${String(value)} ${label}. ${description}`
          }
        >
          <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-accent text-primary">
            <Icon aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            {loading || value === undefined ? (
              <Skeleton className="h-8 w-16" />
            ) : (
              <span className="text-3xl leading-none font-semibold tracking-tight text-foreground">
                {value}
              </span>
            )}
            <span className="mt-1 text-sm font-medium text-foreground">{label}</span>
            <span className="text-xs text-muted-foreground">{description}</span>
          </span>
          <ArrowRight
            aria-hidden="true"
            className="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
          />
        </Link>
      ))}
    </div>
  );
}

function DashboardMetricGrid({ loading, stats }: { loading: boolean; stats: DashboardStats }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy={loading}>
      {loading ? (
        <span className="sr-only" role="status" aria-live="polite">
          {t("ui.memuat-statistik-dashboard.59e9c991")}
        </span>
      ) : null}
      {metricCards.map(({ key, title, description, icon: Icon, iconClassName }) => (
        <Card key={title} className="rounded-lg shadow-none">
          <CardHeader className="gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-2">
                <CardDescription className="text-xs font-semibold tracking-[0.12em] uppercase">
                  {title}
                </CardDescription>
                {loading ? (
                  <Skeleton className="h-9 w-20" />
                ) : (
                  <CardTitle className="text-3xl font-semibold tracking-tight">
                    {stats[key]}
                  </CardTitle>
                )}
              </div>

              <div
                className={`flex size-10 shrink-0 items-center justify-center rounded-md ${iconClassName}`}
              >
                <Icon />
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {loading ? (
              <Skeleton className="h-4 w-40" />
            ) : (
              <p className="text-sm text-muted-foreground">{description}</p>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function DashboardChartSkeleton() {
  return (
    <div className="flex h-72 flex-col gap-3 pt-2" role="status" aria-live="polite">
      <span className="sr-only">{t("ui.memuat-grafik-aktivitas.18b1381b")}</span>
      <div className="grid flex-1 grid-cols-6 items-end gap-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
      <div className="flex items-center gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-24" />
      </div>
    </div>
  );
}

function ActivityAccessibleTable({ activity }: { activity: DashboardActivityPoint[] }) {
  return (
    <div className="sr-only">
      <table>
        <caption>{t("ui.data-aktivitas-permohonan-dan-ke.4c66f867")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("ui.tanggal.807151f2")}</th>
            <th scope="col">{t("ui.permohonan.2adeb904")}</th>
            <th scope="col">{t("ui.keberatan.f5d6602b")}</th>
          </tr>
        </thead>
        <tbody>
          {activity.map((point) => (
            <tr key={point.date}>
              <td>{formatDate(point.date)}</td>
              <td>{point.requests}</td>
              <td>{point.objections}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DashboardRecentRequests({
  loading,
  recent,
}: {
  loading: boolean;
  recent: ApplicationSummary[];
}) {
  if (loading) {
    return (
      <div className="flex flex-col gap-3 p-6" role="status" aria-live="polite">
        <span className="sr-only">{t("ui.memuat-permohonan-terbaru.d145a416")}</span>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  if (recent.length === 0) {
    return (
      <Empty className="rounded-none border-0 py-10 md:py-14" role="status" aria-live="polite">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileText />
          </EmptyMedia>
          <EmptyTitle>{t("ui.belum-ada-permohonan.8b0d52e1")}</EmptyTitle>
          <EmptyDescription>{t("ui.permohonan-terbaru-akan-muncul-d.e3d696b0")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent />
      </Empty>
    );
  }

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("ui.nomor-tiket.e90840c1")}</TableHead>
            <TableHead>{t("ui.nama-pemohon.b8a33052")}</TableHead>
            <TableHead>{t("ui.status.bae7d5be")}</TableHead>
            <TableHead>{t("ui.tanggal-masuk.9e528278")}</TableHead>
            <TableHead className="text-right">{t("ui.aksi.60ad46d8")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {recent.map((item) => (
            <TableRow key={item.id}>
              <TableCell className="whitespace-nowrap">
                <Badge
                  variant="outline"
                  className="rounded-full px-2.5 py-1 font-mono text-xs font-semibold"
                >
                  {item.ticket_number}
                </Badge>
              </TableCell>
              <TableCell className="font-medium text-foreground">{item.nama_lengkap}</TableCell>
              <TableCell>
                <StatusBadge status={item.status} />
              </TableCell>
              <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                {formatDate(item.created_at)}
              </TableCell>
              <TableCell className="text-right">
                <Button asChild variant="ghost" size="sm">
                  <Link to={`/admin/permohonan/${String(item.id)}`}>
                    <Eye data-icon="inline-start" />
                    Detail
                  </Link>
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function metricText(metric: ServicePerformance["first_response"]): string {
  if (metric.count === 0 || metric.average_seconds === null) return "Belum ada data";
  return `${formatDuration(metric.average_seconds)} · ${String(metric.count)} tiket`;
}

function ServicePerformanceCard({
  title,
  description,
  performance,
}: {
  title: string;
  description: string;
  performance: ServicePerformance;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-4 md:p-5">
      <h3 className="text-base font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            {t("ui.rata-rata-respons-pertama.6163d1e3")}
          </dt>
          <dd className="mt-1 text-lg font-semibold text-foreground">
            {metricText(performance.first_response)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            {t("ui.rata-rata-penyelesaian.0bfb3738")}
          </dt>
          <dd className="mt-1 text-lg font-semibold text-foreground">
            {metricText(performance.resolution)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function PerformanceSection({
  isLoading,
  error,
  data,
  days,
  onDaysChange,
  onRetry,
}: {
  isLoading: boolean;
  error: string | null;
  data: DashboardPerformance | null;
  days: 7 | 30 | 90;
  onDaysChange: (days: 7 | 30 | 90) => void;
  onRetry: () => void;
}) {
  return (
    <Card className="shadow-none">
      <CardHeader className="gap-4 border-b">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 flex-col gap-2">
            <CardTitle>{t("ui.kinerja-pelayanan.17307412")}</CardTitle>
            <CardDescription>{t("ui.berdasarkan-tanggal-respons-pert.87ab8188")}</CardDescription>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Periode kinerja">
            {([7, 30, 90] as const).map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={days === option ? "default" : "outline"}
                aria-pressed={days === option}
                onClick={() => {
                  onDaysChange(option);
                }}
              >
                {option} hari terakhir
              </Button>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-5">
        {error ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>{t("ui.statistik-kinerja-gagal-dimuat.ac3ab921")}</AlertTitle>
            <AlertDescription>
              <p>{error}</p>
              <div className="mt-3">
                <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                  <RefreshCcw data-icon="inline-start" />
                  Coba lagi
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : isLoading || !data ? (
          <div className="grid gap-4 lg:grid-cols-2" role="status" aria-live="polite">
            <span className="sr-only">{t("ui.memuat-statistik-kinerja.6b6873ea")}</span>
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-36 w-full" />
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <ServicePerformanceCard
              title="Permohonan Informasi"
              description="Rata-rata dari tiket yang memiliki catatan waktu valid."
              performance={data.requests}
            />
            <ServicePerformanceCard
              title="Keberatan"
              description="Rata-rata dari tiket yang memiliki catatan waktu valid."
              performance={data.objections}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminDashboardPage() {
  const queueSummary = useQueueSummaryOptional();
  const [ownStats, setOwnStats] = useState<DashboardStats | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summaryLoadedKey, setSummaryLoadedKey] = useState<number | null>(null);
  const [activity, setActivity] = useState<DashboardActivityPoint[]>([]);
  const [recent, setRecent] = useState<ApplicationSummary[]>([]);
  const [loadedKey, setLoadedKey] = useState<number | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [performanceDays, setPerformanceDays] = useState<7 | 30 | 90>(30);
  const [performance, setPerformance] = useState<DashboardPerformance | null>(null);
  const [performanceLoadedKey, setPerformanceLoadedKey] = useState<string | null>(null);
  const [performanceError, setPerformanceError] = useState<string | null>(null);

  const stats = queueSummary ? queueSummary.summary : ownStats;
  const summaryLoading = queueSummary
    ? queueSummary.summary === null && queueSummary.loading
    : ownStats === null && summaryLoadedKey !== refreshKey;
  const contentLoading = loadedKey !== refreshKey;
  const loading = summaryLoading || contentLoading;
  const error = queueSummary?.error ?? summaryError ?? contentError;
  const performanceKey = `${String(refreshKey)}:${String(performanceDays)}`;
  const performanceLoading = performanceLoadedKey !== performanceKey;

  useEffect(() => {
    if (queueSummary) return;
    const controller = new AbortController();
    const key = refreshKey;

    apiFetch("/api/admin/dashboard/summary", { signal: controller.signal })
      .then((value) => {
        const next = dashboardStatsSchema.parse(value);
        if (controller.signal.aborted) return;
        setOwnStats(next);
        setSummaryError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        setOwnStats(null);
        setSummaryError(caught instanceof Error ? caught.message : "Dashboard gagal dimuat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setSummaryLoadedKey(key);
      });

    return () => {
      controller.abort();
    };
  }, [queueSummary, refreshKey]);

  useEffect(() => {
    const controller = new AbortController();
    const key = refreshKey;

    Promise.all([
      apiFetch("/api/admin/dashboard/activity?days=30", {
        signal: controller.signal,
      }).then((value) => z.array(dashboardActivityPointSchema).parse(value)),
      apiFetch("/api/admin/dashboard/recent?limit=5", {
        signal: controller.signal,
      }).then((value) => z.array(applicationSummarySchema).parse(value)),
    ])
      .then(([points, applications]) => {
        if (controller.signal.aborted) return;
        setActivity(Array.isArray(points) ? points : []);
        setRecent(Array.isArray(applications) ? applications : []);
        setContentError(null);
      })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") return;
        setContentError(caught instanceof Error ? caught.message : "Dashboard gagal dimuat.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadedKey(key);
      });

    return () => {
      controller.abort();
    };
  }, [refreshKey]);

  useEffect(() => {
    const controller = new AbortController();
    const key = `${String(refreshKey)}:${String(performanceDays)}`;

    apiFetch(`/api/admin/dashboard/performance?days=${String(performanceDays)}`, {
      signal: controller.signal,
    })
      .then((value) => {
        const next = dashboardPerformanceSchema.parse(value);
        if (controller.signal.aborted) return;
        setPerformance(next);
        setPerformanceError(null);
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (caught instanceof DOMException && caught.name === "AbortError") return;
        setPerformance(null);
        setPerformanceError(
          caught instanceof Error ? caught.message : "Statistik kinerja gagal dimuat.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setPerformanceLoadedKey(key);
      });

    return () => {
      controller.abort();
    };
  }, [performanceDays, refreshKey]);

  const retry = () => {
    setSummaryError(null);
    setContentError(null);
    setPerformanceError(null);
    queueSummary?.refresh();
    setRefreshKey((value) => value + 1);
  };

  const distribution = distributionMeta.map((item) => ({
    name: item.name,
    value: stats ? stats[item.key] : 0,
    color: item.color,
    fill: item.color,
    badgeClassName: item.badgeClassName,
  }));

  return (
    <div className="flex flex-col gap-5 py-1 md:gap-6 md:py-2">
      <PageHeader
        title="Dashboard PPID"
        description="Ringkasan antrean, statistik, dan aktivitas layanan permohonan serta keberatan informasi."
      />

      {error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>{t("ui.dashboard-gagal-dimuat.fb095885")}</AlertTitle>
          <AlertDescription>
            <p>{error}</p>
            <div className="mt-3">
              <Button type="button" variant="outline" onClick={retry}>
                <RefreshCcw data-icon="inline-start" />
                Coba Lagi
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      <PriorityQueueLinks loading={summaryLoading} stats={stats} />

      <DashboardMetricGrid loading={loading} stats={stats ?? emptyStats} />

      <PerformanceSection
        isLoading={performanceLoading}
        error={performanceError}
        data={performance}
        days={performanceDays}
        onDaysChange={(days) => {
          setPerformanceError(null);
          setPerformanceDays(days);
        }}
        onRetry={() => {
          setPerformanceError(null);
          setRefreshKey((value) => value + 1);
        }}
      />

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle>{t("ui.aktivitas-30-hari-terakhir.62ea33a2")}</CardTitle>
            <CardDescription>{t("ui.tren-jumlah-permohonan-dan-keber.1a9fdc6c")}</CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <DashboardChartSkeleton />
            ) : (
              <div>
                <div className="h-72 w-full pt-2" aria-hidden="true">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={activity}>
                      <CartesianGrid
                        vertical={false}
                        stroke="var(--border)"
                        strokeDasharray="3 3"
                      />
                      <XAxis
                        dataKey="date"
                        tickFormatter={(value: string) =>
                          formatDate(value, { day: "2-digit", month: "short" })
                        }
                        minTickGap={25}
                        stroke="var(--muted-foreground)"
                        fontSize={12}
                      />
                      <YAxis allowDecimals={false} stroke="var(--muted-foreground)" fontSize={12} />
                      <Tooltip
                        labelFormatter={(value: unknown) =>
                          formatDate(
                            value instanceof Date
                              ? value.toISOString()
                              : typeof value === "string" || typeof value === "number"
                                ? String(value)
                                : undefined,
                          )
                        }
                      />
                      <Area
                        type="monotone"
                        dataKey="requests"
                        name="Permohonan"
                        stroke="var(--chart-1)"
                        strokeWidth={2}
                        fill="var(--chart-1)"
                        fillOpacity={0.14}
                      />
                      <Area
                        type="monotone"
                        dataKey="objections"
                        name="Keberatan"
                        stroke="var(--destructive)"
                        strokeWidth={2}
                        fill="var(--destructive)"
                        fillOpacity={0.1}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
                <ActivityAccessibleTable activity={activity} />
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader>
            <CardTitle>{t("ui.distribusi-status-permohonan.6c84fbab")}</CardTitle>
            <CardDescription>{t("ui.komposisi-status-permohonan-saat.551c74c8")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            {loading ? (
              <div role="status" aria-live="polite">
                <span className="sr-only">{t("ui.memuat-distribusi-status.62e24e19")}</span>
                <Skeleton className="h-52 w-full" />
                <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              </div>
            ) : (
              <>
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={distribution}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={55}
                        outerRadius={78}
                        paddingAngle={4}
                      />
                      <Tooltip />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  {distribution.map((item) => (
                    <div
                      key={item.name}
                      className="rounded-md border border-border bg-muted/20 p-3"
                    >
                      <Badge variant="outline" className={item.badgeClassName}>
                        {item.name}
                      </Badge>
                      <p className="mt-3 text-2xl font-semibold tracking-tight">{item.value}</p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="shadow-none">
        <CardHeader className="gap-4 border-b sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-2">
            <CardTitle>{t("ui.permohonan-terbaru.9fe112c3")}</CardTitle>
            <CardDescription>{t("ui.lima-permohonan-terakhir-yang-ma.e347c71b")}</CardDescription>
          </div>

          <Button asChild variant="outline" size="sm">
            <Link to="/admin/permohonan/antrian">
              {t("ui.lihat-semua-antrian.4cd92b35")}
              <ArrowRight data-icon="inline-end" />
            </Link>
          </Button>
        </CardHeader>
        <CardContent className="px-0">
          <DashboardRecentRequests loading={loading} recent={recent} />
        </CardContent>
      </Card>
    </div>
  );
}
