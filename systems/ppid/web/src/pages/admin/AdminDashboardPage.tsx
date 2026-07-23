import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { CheckCircle2, Clock3, Eye, FileText, MessageSquareWarning, XCircle } from "lucide-react"
import { apiFetch, formatDate } from "@/lib/api"
import type { ApplicationSummary, DashboardActivityPoint, DashboardStats } from "@/types/api"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import StatusBadge from "@/components/StatusBadge"
import ErrorState from "@/components/ui/ErrorState"

const emptyStats: DashboardStats = { total: 0, pending: 0, approved: 0, rejected: 0, objections_total: 0, objections_pending: 0, objections_responded: 0 }

export default function AdminDashboardPage() {
  const [stats, setStats] = useState(emptyStats)
  const [activity, setActivity] = useState<DashboardActivityPoint[]>([])
  const [recent, setRecent] = useState<ApplicationSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    Promise.all([
      apiFetch<DashboardStats>("/api/admin/dashboard/summary", { signal: controller.signal }),
      apiFetch<DashboardActivityPoint[]>("/api/admin/dashboard/activity?days=30", { signal: controller.signal }),
      apiFetch<ApplicationSummary[]>("/api/admin/dashboard/recent?limit=5", { signal: controller.signal }),
    ])
      .then(([summary, points, applications]) => { setStats(summary); setActivity(points); setRecent(applications) })
      .catch((caught: unknown) => {
        if (caught instanceof DOMException && caught.name === "AbortError") return
        setError(caught instanceof Error ? caught.message : "Dashboard gagal dimuat.")
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [refreshKey])

  if (error) return <div className="p-6 lg:p-8"><ErrorState message={error} onRetry={() => setRefreshKey((value) => value + 1)} /></div>

  const cards = [
    { title: "Total Permohonan", value: stats.total, icon: FileText, description: "Seluruh permohonan masuk" },
    { title: "Permohonan Menunggu", value: stats.pending, icon: Clock3, description: "Perlu segera ditindaklanjuti" },
    { title: "Permohonan Disetujui", value: stats.approved, icon: CheckCircle2, description: "Permohonan selesai disetujui" },
    { title: "Permohonan Ditolak", value: stats.rejected, icon: XCircle, description: "Permohonan selesai ditolak" },
    { title: "Total Keberatan", value: stats.objections_total, icon: MessageSquareWarning, description: "Seluruh keberatan masuk" },
    { title: "Keberatan Menunggu", value: stats.objections_pending, icon: Clock3, description: "Perlu tanggapan Atasan PPID" },
    { title: "Keberatan Ditanggapi", value: stats.objections_responded, icon: CheckCircle2, description: "Keberatan selesai ditanggapi" },
  ]

  const distribution = [
    { name: "Menunggu", value: stats.pending, color: "#f59e0b" },
    { name: "Disetujui", value: stats.approved, color: "#10b981" },
    { name: "Ditolak", value: stats.rejected, color: "#ef4444" },
  ]

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">Dashboard PPID</h1>
        <p className="mt-1 text-sm text-slate-500">Ringkasan statistik dan aktivitas layanan permohonan & keberatan informasi.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(({ title, value, icon: Icon, description }) => (
          <Card key={title} className="overflow-hidden shadow-xs transition-shadow hover:shadow-md">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-xs font-bold uppercase tracking-wider text-slate-600">{title}</CardTitle>
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
                <Icon className="h-5 w-5" />
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-extrabold text-slate-900">{loading ? "–" : value}</p>
              <p className="mt-1 text-xs text-slate-500">{description}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle className="text-base font-bold text-slate-900">Aktivitas 30 Hari Terakhir</CardTitle>
            <CardDescription className="text-xs text-slate-500">Tren jumlah permohonan dan keberatan yang masuk setiap hari.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-72 w-full pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={activity}>
                  <defs>
                    <linearGradient id="requestsGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2563eb" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="objectionsGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#b91c1c" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#b91c1c" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="date" tickFormatter={(value: string) => formatDate(value, { day: "2-digit", month: "short" })} minTickGap={25} stroke="#64748b" fontSize={12} />
                  <YAxis allowDecimals={false} stroke="#64748b" fontSize={12} />
                  <Tooltip labelFormatter={(value) => formatDate(String(value))} />
                  <Area type="monotone" dataKey="requests" name="Permohonan" stroke="#2563eb" strokeWidth={2} fill="url(#requestsGradient)" />
                  <Area type="monotone" dataKey="objections" name="Keberatan" stroke="#b91c1c" strokeWidth={2} fill="url(#objectionsGradient)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-xs">
          <CardHeader>
            <CardTitle className="text-base font-bold text-slate-900">Distribusi Status Permohonan</CardTitle>
            <CardDescription className="text-xs text-slate-500">Komposisi status permohonan saat ini.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-center justify-center">
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={distribution} dataKey="value" nameKey="name" innerRadius={55} outerRadius={78} paddingAngle={4}>
                    {distribution.map((item) => <Cell key={item.name} fill={item.color} />)}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="grid w-full grid-cols-3 gap-2 border-t pt-4 text-center text-xs">
              {distribution.map((item) => (
                <div key={item.name} className="flex flex-col items-center">
                  <span className="mb-1 block h-2.5 w-2.5 rounded-full" style={{ background: item.color }} />
                  <span className="font-medium text-slate-700">{item.name}</span>
                  <span className="font-bold text-slate-900">{stats[item.name === "Menunggu" ? "pending" : item.name === "Disetujui" ? "approved" : "rejected"]}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="shadow-xs">
        <CardHeader className="flex flex-row items-center justify-between border-b bg-slate-50/50 px-6 py-4">
          <div>
            <CardTitle className="text-base font-bold text-slate-900">Permohonan Terbaru</CardTitle>
            <CardDescription className="text-xs text-slate-500">5 permohonan terakhir yang masuk ke dalam sistem.</CardDescription>
          </div>
          <Button asChild variant="outline" size="sm" className="bg-white">
            <Link to="/admin/permohonan/antrian">Lihat semua antrian</Link>
          </Button>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader className="bg-slate-50">
              <TableRow>
                <TableHead className="font-semibold text-slate-700">Nomor Tiket</TableHead>
                <TableHead className="font-semibold text-slate-700">Nama Pemohon</TableHead>
                <TableHead className="font-semibold text-slate-700">Status</TableHead>
                <TableHead className="font-semibold text-slate-700">Tanggal Masuk</TableHead>
                <TableHead className="font-semibold text-slate-700">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-40 text-center text-slate-400">
                    Memuat data...
                  </TableCell>
                </TableRow>
              ) : recent.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-40 text-center text-slate-400">
                    Belum ada permohonan.
                  </TableCell>
                </TableRow>
              ) : (
                recent.map((item) => (
                  <TableRow key={item.id} className="transition-colors">
                    <TableCell className="whitespace-nowrap">
                      <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-slate-800 border border-slate-200">
                        {item.ticket_number}
                      </span>
                    </TableCell>
                    <TableCell className="font-medium text-slate-900">
                      {item.nama_lengkap}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={item.status} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-slate-500">
                      {formatDate(item.created_at)}
                    </TableCell>
                    <TableCell>
                      <Button
                        asChild
                        variant="ghost"
                        size="sm"
                        className="text-slate-700 hover:text-slate-950"
                      >
                        <Link to={`/admin/permohonan/${item.id}`}>
                          <Eye className="mr-1.5 h-4 w-4" /> Detail
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
