import { useEffect, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { Eye, Search } from "lucide-react"
import { apiFetch, formatDate } from "@/lib/api"
import type { ObjectionSummary, PaginatedResponse } from "@/types/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import ErrorState from "@/components/ui/ErrorState"

const PAGE_SIZE = 10

function ObjectionStatusBadge({ status }: Pick<ObjectionSummary, "status">) {
  return status === "pending"
    ? <span className="inline-flex rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">Menunggu</span>
    : <span className="inline-flex rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">Ditanggapi</span>
}

export default function AdminObjectionsPage({ mode }: { mode: "queue" | "history" }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const page = Math.max(1, Number(searchParams.get("page")) || 1)
  const search = searchParams.get("search") ?? ""
  const [draftSearch, setDraftSearch] = useState(search)
  const [data, setData] = useState<PaginatedResponse<ObjectionSummary>>({ items: [], total: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const status = mode === "queue" ? "pending" : "responded"

  useEffect(() => { 
    setDraftSearch(search) 
  }, [search])

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ status, page: String(page), page_size: String(PAGE_SIZE) })
    if (search) params.set("search", search)
      
    setLoading(true)
    setError(null)
    
    apiFetch<PaginatedResponse<ObjectionSummary>>(`/api/admin/keberatan?${params.toString()}`, { signal: controller.signal })
      .then(setData)
      .catch((caught: unknown) => { 
        if (!(caught instanceof DOMException && caught.name === "AbortError")) {
          setError(caught instanceof Error ? caught.message : "Data keberatan gagal dimuat.") 
        }
      })
      .finally(() => { 
        if (!controller.signal.aborted) setLoading(false) 
      })
      
    return () => controller.abort()
  }, [page, search, status, refreshKey])

  const submitSearch = (event: React.FormEvent) => { 
    event.preventDefault()
    const next = new URLSearchParams({ page: "1" })
    if (draftSearch.trim()) next.set("search", draftSearch.trim())
    setSearchParams(next) 
  }
  
  const changePage = (value: number) => { 
    const next = new URLSearchParams(searchParams)
    next.set("page", String(value))
    setSearchParams(next) 
  }
  
  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider text-red-700">
          Keberatan Informasi
        </p>
        <h1 className="mt-1 text-2xl font-bold sm:text-3xl">
          {mode === "queue" ? "Antrian Keberatan" : "Riwayat Keberatan"}
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          {mode === "queue" 
            ? "Keberatan yang menunggu tanggapan Atasan PPID." 
            : "Keberatan yang telah selesai ditanggapi."}
        </p>
      </div>

      <form onSubmit={submitSearch} className="flex max-w-xl gap-2" role="search">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input 
            className="pl-9" 
            value={draftSearch} 
            onChange={(event) => setDraftSearch(event.target.value)} 
            placeholder="Cari registrasi, pemohon, atau nomor permohonan" 
            aria-label="Cari keberatan" 
          />
        </div>
        <Button type="submit" className="bg-red-700 hover:bg-red-800">
          Cari
        </Button>
      </form>

      {error ? (
        <ErrorState message={error} onRetry={() => setRefreshKey((value) => value + 1)} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead className="font-semibold text-slate-700">
                    No. Registrasi
                  </TableHead>
                  <TableHead className="font-semibold text-slate-700">
                    No. Permohonan
                  </TableHead>
                  <TableHead className="font-semibold text-slate-700">
                    Nama Pemohon
                  </TableHead>
                  <TableHead className="font-semibold text-slate-700">
                    Jenis Keberatan
                  </TableHead>
                  <TableHead className="font-semibold text-slate-700">
                    Status
                  </TableHead>
                  <TableHead className="font-semibold text-slate-700">
                    Tanggal Masuk
                  </TableHead>
                  <TableHead className="font-semibold text-slate-700">
                    Aksi
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={7} className="h-40 text-center text-slate-400">
                      Memuat data...
                    </TableCell>
                  </TableRow>
                ) : data.items.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="h-40 text-center text-slate-400">
                      {search 
                        ? "Keberatan tidak ditemukan." 
                        : mode === "queue" 
                          ? "Tidak ada keberatan dalam antrian." 
                          : "Belum ada riwayat keberatan."}
                    </TableCell>
                  </TableRow>
                ) : (
                  data.items.map((item) => (
                    <TableRow key={item.id} className="transition-colors hover:bg-slate-50">
                      <TableCell className="whitespace-nowrap">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-red-800 border border-slate-200">
                          {item.ticket_number}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <span className="inline-flex items-center rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-slate-800 border border-slate-200">
                          {item.nomor_permohonan}
                        </span>
                      </TableCell>
                      <TableCell className="font-medium text-slate-900">
                        {item.nama_lengkap}
                      </TableCell>
                      <TableCell>
                        <p className="line-clamp-2 text-sm text-slate-600">
                          {item.jenis_keberatan}
                        </p>
                      </TableCell>
                      <TableCell>
                        <ObjectionStatusBadge status={item.status} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-slate-500">
                        {formatDate(item.created_at)}
                      </TableCell>
                      <TableCell>
                        <Button asChild variant="ghost" size="sm" className="text-slate-700 hover:text-slate-950">
                          <Link to={`/admin/keberatan/${item.id}`}>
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
