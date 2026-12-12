import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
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
  XCircle,
} from "lucide-react";
import { apiFetch, formatDate } from "@/lib/api";
import type { ApplicationSummary, DashboardActivityPoint, DashboardStats } from "@/types/api";
import { PageHeader } from "@/components/admin/page-header";
import { useQueueSummaryOptional } from "@/contexts/QueueSummaryContext";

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

const emptyStats: DashboardStats = {
  total: 0,
  pending: 0,
  approved: 0,
  rejected: 0,
  objections_total: 0,
  objections_pending: 0,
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
  key: keyof Pick<DashboardStats, "pending" | "approved" | "rejected">;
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
      description: "Buka antrean permohonan",
      value: stats?.pending,
      to: "/admin/permohonan/antrian",
      icon: ClipboardList,
    },
    {
      label: "Keberatan menunggu",
      description: "Buka antrean keberatan",
      value: stats?.objections_pending,
      to: "/admin/keberatan/antrian",
      icon: MessageSquareWarning,
    },
  ] as const;

  return (
    <div className="grid gap-3 sm:grid-cols-2" aria-busy={loading}>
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
          Memuat statistik dashboard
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
      <span className="sr-only">Memuat grafik aktivitas</span>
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
        <caption>Data aktivitas permohonan dan keberatan 30 hari terakhir</caption>
        <thead>
          <tr>
            <th scope="col">Tanggal</th>
            <th scope="col">Permohonan</th>
            <th scope="col">Keberatan</th>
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
        <span className="sr-only">Memuat permohonan terbaru</span>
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
          <EmptyTitle>Belum ada permohonan.</EmptyTitle>
          <EmptyDescription>
            Permohonan terbaru akan muncul di sini setelah ada data masuk ke sistem.
          </EmptyDescription>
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
            <TableHead>Nomor Tiket</TableHead>
            <TableHead>Nama Pemohon</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Tanggal Masuk</TableHead>
            <TableHead className="text-right">Aksi</TableHead>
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

  const stats = queueSummary ? queueSummary.summary : ownStats;
  const summaryLoading = queueSummary
    ? queueSummary.summary === null && queueSummary.loading
    : ownStats === null && summaryLoadedKey !== refreshKey;
  const contentLoading = loadedKey !== refreshKey;
  const loading = summaryLoading || contentLoading;
  const error = queueSummary?.error ?? summaryError ?? contentError;

  useEffect(() => {
    if (queueSummary) return;
    const controller = new AbortController();
    const key = refreshKey;

    apiFetch<DashboardStats>("/api/admin/dashboard/summary", { signal: controller.signal })
      .then((next) => {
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
      apiFetch<DashboardActivityPoint[]>("/api/admin/dashboard/activity?days=30", {
        signal: controller.signal,
      }),
      apiFetch<ApplicationSummary[]>("/api/admin/dashboard/recent?limit=5", {
        signal: controller.signal,
      }),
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

  const retry = () => {
    setSummaryError(null);
    setContentError(null);
    queueSummary?.refresh();
    setRefreshKey((value) => value + 1);
  };

  const distribution = distributionMeta.map((item) => ({
    name: item.name,
    value: stats ? stats[item.key] : 0,
    color: item.color,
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
          <AlertTitle>Dashboard gagal dimuat.</AlertTitle>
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

      {!error ? (
        <>
          <PriorityQueueLinks loading={summaryLoading} stats={stats} />

          <DashboardMetricGrid loading={loading} stats={stats ?? emptyStats} />

          <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
            <Card className="shadow-none">
              <CardHeader>
                <CardTitle>Aktivitas 30 Hari Terakhir</CardTitle>
                <CardDescription>
                  Tren jumlah permohonan dan keberatan yang masuk setiap hari.
                </CardDescription>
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
                          <YAxis
                            allowDecimals={false}
                            stroke="var(--muted-foreground)"
                            fontSize={12}
                          />
                          <Tooltip labelFormatter={(value) => formatDate(String(value))} />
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
                <CardTitle>Distribusi Status Permohonan</CardTitle>
                <CardDescription>Komposisi status permohonan saat ini.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-6">
                {loading ? (
                  <div role="status" aria-live="polite">
                    <span className="sr-only">Memuat distribusi status</span>
                    <Skeleton className="h-52 w-full" />
                    <div className="grid grid-cols-3 gap-2">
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
                          >
                            {distribution.map((item) => (
                              <Cell key={item.name} fill={item.color} />
                            ))}
                          </Pie>
                          <Tooltip />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-3">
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
                <CardTitle>Permohonan Terbaru</CardTitle>
                <CardDescription>
                  Lima permohonan terakhir yang masuk ke dalam sistem.
                </CardDescription>
              </div>

              <Button asChild variant="outline" size="sm">
                <Link to="/admin/permohonan/antrian">
                  Lihat semua antrian
                  <ArrowRight data-icon="inline-end" />
                </Link>
              </Button>
            </CardHeader>
            <CardContent className="px-0">
              <DashboardRecentRequests loading={loading} recent={recent} />
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
