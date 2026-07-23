import { useEffect, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { Archive, ChevronDown, Filter, Search, ShieldCheck } from "lucide-react"
import { apiFetch, formatDate } from "@/lib/api"
import type { ApplicationArchiveResponse, PublicApplicationArchive } from "@/types/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import ErrorState from "@/components/ui/ErrorState"

const PAGE_SIZE = 10
const emptyData: ApplicationArchiveResponse = { items: [], total: 0, page: 1, page_size: PAGE_SIZE, years: [] }

function DecisionBadge({ status }: { status: PublicApplicationArchive["status"] }) {
  return status === "approved"
    ? <span className="inline-flex whitespace-nowrap rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800">Dikabulkan</span>
    : <span className="inline-flex whitespace-nowrap rounded-full bg-red-100 px-3 py-1 text-xs font-semibold text-red-800">Ditolak</span>
}

export default function ApplicationArchivePage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const page = Math.max(1, Number(searchParams.get("page")) || 1)
  const search = searchParams.get("search") ?? ""
  const decision = searchParams.get("decision") ?? ""
  const year = searchParams.get("year") ?? ""
  const [draftSearch, setDraftSearch] = useState(search)
  const [draftDecision, setDraftDecision] = useState(decision)
  const [draftYear, setDraftYear] = useState(year)
  const [data, setData] = useState<ApplicationArchiveResponse>(emptyData)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)

  useEffect(() => { setDraftSearch(search); setDraftDecision(decision); setDraftYear(year) }, [search, decision, year])
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) })
    if (search) params.set("search", search)
    if (decision) params.set("decision", decision)
    if (year) params.set("year", year)
    setLoading(true); setError(null)
    apiFetch<ApplicationArchiveResponse>(`/api/public/data-permohonan?${params.toString()}`, { signal: controller.signal })
      .then(setData)
      .catch((caught: unknown) => { if (!(caught instanceof DOMException && caught.name === "AbortError")) setError(caught instanceof Error ? caught.message : "Arsip gagal dimuat.") })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [page, search, decision, year, refreshKey])

  const applyFilters = (event: React.FormEvent) => {
    event.preventDefault()
    const next = new URLSearchParams({ page: "1" })
    if (draftSearch.trim()) next.set("search", draftSearch.trim())
    if (draftDecision) next.set("decision", draftDecision)
    if (draftYear) next.set("year", draftYear)
    setSearchParams(next)
  }
  const clearFilters = () => { setDraftSearch(""); setDraftDecision(""); setDraftYear(""); setSearchParams({ page: "1" }) }
  const changePage = (value: number) => { const next = new URLSearchParams(searchParams); next.set("page", String(value)); setSearchParams(next); window.scrollTo({ top: 0, behavior: "smooth" }) }
  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE))

  return (
    <>
      <section className="bg-gradient-to-r from-blue-950 via-blue-800 to-cyan-700 text-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
          <p className="text-sm font-semibold uppercase tracking-[0.18em] text-blue-200">
            Layanan PPID
          </p>
          <h1 className="mt-3 text-4xl font-bold sm:text-5xl">
            Data Permohonan Informasi
          </h1>
          <p className="mt-4 max-w-3xl text-base leading-7 text-blue-100 sm:text-lg">
            Arsip permohonan informasi publik yang telah selesai diproses oleh PPID Kabupaten Bojonegoro.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-7xl space-y-7 px-4 py-10 sm:px-6 lg:px-8">
        <div className="flex items-start gap-3 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-950">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" />
          <p>
            Data ditampilkan untuk transparansi sesuai ketentuan <strong>UU No. 14 Tahun 2008 tentang Keterbukaan Informasi Publik</strong>. 
            Nama, identitas, alamat, kontak, dan dokumen pribadi pemohon tidak ditampilkan.
          </p>
        </div>

        <form onSubmit={applyFilters} className="rounded-xl border border-blue-100 bg-white p-5 shadow-sm" role="search">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-[1.4fr_1fr_1fr_auto] xl:items-end">
            <div className="space-y-2.5">
              <label htmlFor="archive-search" className="block text-sm font-semibold text-slate-700">Cari</label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input 
                  id="archive-search" 
                  className="h-10 pl-9" 
                  value={draftSearch} 
                  onChange={(event) => setDraftSearch(event.target.value)} 
                  placeholder="No. registrasi atau informasi dimohon..." 
                />
              </div>
            </div>
            <div className="space-y-2.5">
              <label htmlFor="archive-decision" className="block text-sm font-semibold text-slate-700">Keputusan</label>
              <div className="relative">
                <select 
                  id="archive-decision" 
                  value={draftDecision} 
                  onChange={(event) => setDraftDecision(event.target.value)} 
                  className="h-10 w-full appearance-none rounded-md border border-input bg-white pl-3.5 pr-10 text-sm focus:border-blue-600 focus:outline-none"
                >
                  <option value="">Semua keputusan</option>
                  <option value="approved">Dikabulkan</option>
                  <option value="rejected">Ditolak</option>
                </select>
                <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              </div>
            </div>
            <div className="space-y-2.5">
              <label htmlFor="archive-year" className="block text-sm font-semibold text-slate-700">Tahun</label>
              <div className="relative">
                <select 
                  id="archive-year" 
                  value={draftYear} 
                  onChange={(event) => setDraftYear(event.target.value)} 
                  className="h-10 w-full appearance-none rounded-md border border-input bg-white pl-3.5 pr-10 text-sm focus:border-blue-600 focus:outline-none"
                >
                  <option value="">Semua tahun</option>
                  {data.years.map((item) => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              </div>
            </div>
            <div className="flex gap-2">
              <Button type="submit" className="h-10 bg-blue-800 hover:bg-blue-900">
                <Filter className="mr-2 h-4 w-4" />Filter
              </Button>
              {(search || decision || year) && (
                <Button type="button" variant="ghost" className="h-10" onClick={clearFilters}>Reset</Button>
              )}
            </div>
          </div>
        </form>

        {error ? (
          <ErrorState message={error} onRetry={() => setRefreshKey((value) => value + 1)} />
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-slate-50">
                  <TableRow>
                    <TableHead className="font-semibold text-slate-700">No. Registrasi</TableHead>
                    <TableHead className="font-semibold text-slate-700">Tanggal Masuk</TableHead>
                    <TableHead className="font-semibold text-slate-700">Informasi Dimohon</TableHead>
                    <TableHead className="font-semibold text-slate-700">Keputusan</TableHead>
                    <TableHead className="font-semibold text-slate-700">Selesai Diproses</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableRow>
                      <TableCell colSpan={5} className="h-40 text-center text-slate-400">
                        Memuat data permohonan...
                      </TableCell>
                    </TableRow>
                  ) : data.items.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="h-40 text-center text-slate-400">
                        <Archive className="mx-auto h-8 w-8 text-slate-300" />
                        <p className="mt-3 font-medium text-slate-700">Data tidak ditemukan</p>
                        <p className="mt-1 text-sm text-slate-500">Coba ubah kata kunci atau filter pencarian.</p>
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.items.map((item) => (
                      <TableRow key={item.id} className="transition-colors">
                        <TableCell className="whitespace-nowrap">
                          <span className="inline-flex items-center rounded-md bg-blue-50 px-2.5 py-1 font-mono text-xs font-semibold text-blue-800 border border-blue-200">
                            {item.ticket_number}
                          </span>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm text-slate-600">
                          {formatDate(item.created_at, { day: "2-digit", month: "2-digit", year: "numeric" })}
                        </TableCell>
                        <TableCell>
                          <p className="mx-auto max-w-2xl whitespace-pre-wrap text-sm leading-6 text-slate-900">
                            {item.rincian_informasi}
                          </p>
                        </TableCell>
                        <TableCell>
                          <DecisionBadge status={item.status} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm text-slate-600">
                          {formatDate(item.processed_at, { day: "2-digit", month: "2-digit", year: "numeric" })}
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
                  Menampilkan {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)} dari {data.total} data selesai
                </p>
                <div className="flex items-center gap-2">
                  <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => changePage(page - 1)}>
                    Sebelumnya
                  </Button>
                  <span className="px-2 text-sm" aria-current="page">
                    {page} / {totalPages}
                  </span>
                  <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => changePage(page + 1)}>
                    Berikutnya
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
