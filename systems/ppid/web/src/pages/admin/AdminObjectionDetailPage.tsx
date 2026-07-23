import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { ArrowLeft, CheckCircle2, Download, FileText, Loader2, MessageSquareText } from "lucide-react"
import { apiFetch, downloadFile, formatBytes, formatDate } from "@/lib/api"
import type { ObjectionDetail } from "@/types/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import ErrorState from "@/components/ui/ErrorState"

function DetailItem({ label, value, wide = false }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return <div className={wide ? "sm:col-span-2" : ""}><dt className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</dt><dd className="mt-1 break-words whitespace-pre-wrap text-sm leading-6 text-slate-900">{value || "-"}</dd></div>
}

export default function AdminObjectionDetailPage() {
  const { id = "" } = useParams()
  const [objection, setObjection] = useState<ObjectionDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [adminResponse, setAdminResponse] = useState("")
  const [actionError, setActionError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(null)
    apiFetch<ObjectionDetail>(`/api/admin/keberatan/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(setObjection)
      .catch((caught: unknown) => { if (!(caught instanceof DOMException && caught.name === "AbortError")) setError(caught instanceof Error ? caught.message : "Keberatan gagal dimuat.") })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [id, refreshKey])

  const handleDownload = async () => {
    if (!objection?.berkas) return
    setDownloading(true); setActionError(null)
    try { await downloadFile(`/api/admin/keberatan/${id}/berkas/download`, objection.berkas.nama_file_asli) }
    catch (caught) { setActionError(caught instanceof Error ? caught.message : "Berkas gagal diunduh.") }
    finally { setDownloading(false) }
  }

  const handleRespond = async (event: React.FormEvent) => {
    event.preventDefault(); setActionError(null)
    const response = adminResponse.trim()
    if (!response) { setActionError("Tanggapan tertulis wajib diisi."); return }
    setSubmitting(true)
    try {
      const updated = await apiFetch<ObjectionDetail>(`/api/admin/keberatan/${id}/respond`, { method: "POST", body: JSON.stringify({ admin_response: response }) })
      setObjection(updated); setDialogOpen(false); setAdminResponse("")
    } catch (caught) { setActionError(caught instanceof Error ? caught.message : "Tanggapan gagal disimpan.") }
    finally { setSubmitting(false) }
  }

  if (loading) return <div className="flex min-h-80 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-red-700" /><span className="sr-only">Memuat keberatan</span></div>
  if (error || !objection) return <div className="p-6 lg:p-8"><ErrorState message={error ?? "Keberatan tidak ditemukan."} onRetry={() => setRefreshKey((value) => value + 1)} /></div>

  const backTo = objection.status === "pending" ? "/admin/keberatan/antrian" : "/admin/keberatan/riwayat"
  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start"><div><Button asChild variant="ghost" size="sm" className="-ml-3 mb-2"><Link to={backTo}><ArrowLeft className="mr-2 h-4 w-4" />Kembali</Link></Button><div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-bold sm:text-3xl">Detail Keberatan</h1><span className={`rounded-full px-3 py-1 text-xs font-semibold ${objection.status === "pending" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>{objection.status === "pending" ? "Menunggu" : "Ditanggapi"}</span></div><p className="mt-2 font-mono text-sm font-semibold text-red-800">{objection.ticket_number}</p></div>{objection.status === "pending" && <Button className="bg-red-700 hover:bg-red-800" onClick={() => setDialogOpen(true)}><MessageSquareText className="mr-2 h-4 w-4" />Berikan Tanggapan</Button>}</div>
      {actionError && !dialogOpen && <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">{actionError}</div>}

      <div className="grid gap-6 xl:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          <Card><CardHeader><CardTitle>Data Pengaju Keberatan</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2"><DetailItem label="Nama lengkap" value={objection.nama_lengkap} /><DetailItem label="Nomor telepon" value={objection.no_telpon} /><DetailItem label="Email" value={objection.email} /><DetailItem label="Alamat" value={objection.alamat} wide /></dl></CardContent></Card>
          <Card><CardHeader><CardTitle>Detail Keberatan</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2"><DetailItem label="Nomor permohonan" value={objection.nomor_permohonan} /><DetailItem label="Jenis keberatan" value={objection.jenis_keberatan} /><DetailItem label="Alasan keberatan" value={objection.alasan_keberatan} wide /><DetailItem label="Kasus posisi" value={objection.kasus_posisi} wide /></dl></CardContent></Card>
          {objection.admin_response && <Card className="border-emerald-200"><CardHeader><CardTitle className="flex items-center gap-2 text-emerald-900"><CheckCircle2 className="h-5 w-5" />Tanggapan Atasan PPID</CardTitle></CardHeader><CardContent><p className="whitespace-pre-wrap text-sm leading-7 text-slate-800">{objection.admin_response}</p></CardContent></Card>}
        </div>
        <div className="space-y-6">
          <Card><CardHeader><CardTitle className="text-base">Waktu Pemrosesan</CardTitle></CardHeader><CardContent><dl className="space-y-4"><DetailItem label="Diajukan" value={formatDate(objection.created_at, { dateStyle: "long", timeStyle: "short" })} /><DetailItem label="Ditanggapi" value={formatDate(objection.processed_at, { dateStyle: "long", timeStyle: "short" })} /><DetailItem label="Diperbarui" value={formatDate(objection.updated_at, { dateStyle: "long", timeStyle: "short" })} /></dl></CardContent></Card>
          <Card><CardHeader><CardTitle className="text-base">File Pendukung</CardTitle></CardHeader><CardContent>{!objection.berkas ? <p className="text-sm text-slate-500">Tidak ada file pendukung.</p> : <div className="rounded-lg border p-3"><div className="flex items-start gap-3"><FileText className="mt-0.5 h-6 w-6 shrink-0 text-red-700" /><div className="min-w-0"><p className="break-all text-sm font-medium">{objection.berkas.nama_file_asli}</p><p className="mt-1 text-xs text-slate-500">{formatBytes(objection.berkas.ukuran_file)}</p></div></div><Button className="mt-3 w-full" variant="outline" size="sm" onClick={handleDownload} disabled={downloading}><Download className="mr-2 h-4 w-4" />{downloading ? "Mengunduh..." : "Unduh"}</Button></div>}</CardContent></Card>
        </div>
      </div>

      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!submitting) { setDialogOpen(open); setActionError(null) } }}>
        <DialogContent><form onSubmit={handleRespond}><DialogHeader><DialogTitle>Berikan tanggapan keberatan</DialogTitle><DialogDescription>Tanggapan tertulis akan menjadi putusan Atasan PPID. Setelah disimpan, keberatan tidak dapat diubah melalui UI biasa.</DialogDescription></DialogHeader><div className="space-y-2 py-5"><label htmlFor="objection-response" className="text-sm font-medium">Tanggapan tertulis <span className="text-red-600">*</span></label><Textarea id="objection-response" value={adminResponse} onChange={(event) => setAdminResponse(event.target.value)} rows={7} maxLength={20000} autoFocus />{actionError && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">{actionError}</p>}</div><DialogFooter><Button type="button" variant="outline" onClick={() => setDialogOpen(false)} disabled={submitting}>Batal</Button><Button type="submit" className="bg-red-700 hover:bg-red-800" disabled={submitting}>{submitting ? "Menyimpan..." : "Konfirmasi Tanggapan"}</Button></DialogFooter></form></DialogContent>
      </Dialog>
    </div>
  )
}
