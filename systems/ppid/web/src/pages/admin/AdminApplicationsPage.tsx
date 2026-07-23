import { useEffect, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { Eye, Search } from "lucide-react"
import { apiFetch, formatDate } from "@/lib/api"
import type { ApplicationSummary, PaginatedResponse } from "@/types/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import StatusBadge from "@/components/StatusBadge"
import ErrorState from "@/components/ui/ErrorState"

const PAGE_SIZE = 10

export default function AdminApplicationsPage({ mode }: { mode: "queue" | "history" }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const page = Math.max(1, Number(searchParams.get("page")) || 1)
  const search = searchParams.get("search") ?? ""
  const [draftSearch, setDraftSearch] = useState(search)
  const [data, setData] = useState<PaginatedResponse<ApplicationSummary>>({ items: [], total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const status = mode === "queue" ? "pending" : "approved,rejected"

  useEffect(() => {
    setDraftSearch(search)
  }, [search])

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ status, page: String(page), page_size: String(PAGE_SIZE) })
    if (search) params.set("search", search)
    setLoading(true)
    setError(null)
    
    apiFetch<PaginatedResponse<ApplicationSummary>>(`/api/admin/permohonan?${params.toString()}`, { signal: controller.signal })
      .then(setData)
      .catch((caught: unknown) => {
        if (!(caught instanceof DOMException && caught.name === "AbortError")) {
          setError(caught instanceof Error ? caught.message : "Data gagal dimuat.")
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
      
    return () => controller.abort()
  }, [page, search, status, refreshKey])

  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))
  
  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const next = new URLSearchParams()
    if (draftSearch.trim()) next.set("search", draftSearch.trim())
    next.set("page", "1")
    setSearchParams(next)
  }
  
  const changePage = (value: number) => {
    const next = new URLSearchParams(searchParams)
    next.set("page", String(value))
    setSearchParams(next)
  }

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">
          {mode === "queue" ? "Antrian Permohonan" : "Riwayat Permohonan"}
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          {mode === "queue" ? "Permohonan yang masih menunggu tindakan admin." : "Permohonan yang telah disetujui atau ditolak."}
        </p>
      </div>

      <form onSubmit={submitSearch} className="flex max-w-xl gap-2" role="search">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input 
            className="pl-9" 
            value={draftSearch} 
            onChange={(event) => setDraftSearch(event.target.value)} 
            placeholder="Cari tiket, nama, atau rincian" 
            aria-label="Cari permohonan" 
          />
        </div>
        <Button type="submit">Cari</Button>
      </form>

      {error ? (
        <ErrorState message={error} onRetry={() => setRefreshKey((value) => value + 1)} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead className="font-semibold text-slate-700">Nomor Tiket</TableHead>
                  <TableHead className="font-semibold text-slate-700">Nama Pemohon</TableHead>
                  <TableHead className="font-semibold text-slate-700">Rincian Informasi</TableHead>
                  <TableHead className="font-semibold text-slate-700">Status</TableHead>
                  <TableHead className="font-semibold text-slate-700">Tanggal Masuk</TableHead>
                  <TableHead className="font-semibold text-slate-700">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={6} className="h-40 text-center text-slate-400">
                      Memuat data...
                    </TableCell>
                  </TableRow>
                ) : data.items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="h-40 text-center text-slate-400">
                      {search 
                        ? "Permohonan tidak ditemukan." 
                        : mode === "queue" 
                          ? "Tidak ada permohonan dalam antrian." 
                          : "Belum ada riwayat permohonan."}
                    </TableCell>
                  </TableRow>
                ) : (
                  data.items.map((item) => (
                    <TableRow key={item.id} className="transition-colors">
                      <TableCell className="whitespace-nowrap">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-slate-800 border border-slate-200">
                          {item.ticket_number}
                        </span>
                      </TableCell>
                      <TableCell className="font-medium text-slate-900">
                        {item.nama_lengkap}
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-slate-600">
                        {item.rincian_informasi}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={item.status} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-slate-500">
                        {formatDate(item.created_at)}
                      </TableCell>
                      <TableCell>
                        <Button asChild variant="ghost" size="sm" className="text-slate-700 hover:text-slate-950">
                          <Link to={`/admin/permohonan/${item.id}`}>
                            <Eye className="mr-1.5 h-4 w-4" />
                            Detail
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
          
          {!loading && data.total > 0 && (
            <div className="flex flex-col items-center justify-between gap-3 border-t px-5 py-4 sm:flex-row">
              <p className="text-sm text-slate-500">
                Menampilkan {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)} dari {data.total}
              </p>
              <div className="flex gap-2">
                <Button 
                  variant="outline" 
                  size="sm" 
                  disabled={page <= 1} 
                  onClick={() => changePage(page - 1)}
                >
                  Sebelumnya
                </Button>
                <span className="flex items-center px-2 text-sm">
                  {page} / {totalPages}
                </span>
                <Button 
                  variant="outline" 
                  size="sm" 
                  disabled={page >= totalPages} 
                  onClick={() => changePage(page + 1)}
                >
                  Berikutnya
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
