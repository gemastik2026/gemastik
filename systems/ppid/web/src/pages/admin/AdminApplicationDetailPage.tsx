import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { ArrowLeft, Check, Download, FileText, Loader2, X } from "lucide-react"
import { apiFetch, downloadFile, formatBytes, formatDate } from "@/lib/api"
import type { ApplicationDetail, ApplicationFile } from "@/types/api"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import StatusBadge from "@/components/StatusBadge"
import ErrorState from "@/components/ui/ErrorState"

const RESULT_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]

const methodLabels: Record<string, string> = {
  melihat_membaca: "Melihat/membaca",
  tertulis: "Melihat/membaca",
  mendengarkan: "Mendengarkan",
  lisan: "Mendengarkan",
  salinan: "Memperoleh salinan",
  ambil_langsung: "Mengambil langsung",
  ambil: "Mengambil langsung",
  email: "Email",
  pos: "Pos",
  kurir: "Kurir",
  faksimili: "Faksimili",
}

function DetailItem({ label, value, wide = false }: { label: string; value: React.ReactNode; wide?: boolean }) {
  return <div className={wide ? "sm:col-span-2" : ""}><dt className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</dt><dd className="mt-1 break-words whitespace-pre-wrap text-sm leading-6 text-slate-900">{value || "-"}</dd></div>
}

export default function AdminApplicationDetailPage() {
  const { id = "" } = useParams()
  const [application, setApplication] = useState<ApplicationDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [approveOpen, setApproveOpen] = useState(false)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [adminResponse, setAdminResponse] = useState("")
  const [resultFile, setResultFile] = useState<File | null>(null)
  const [rejectionReason, setRejectionReason] = useState("")
  const [actionError, setActionError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [downloadingId, setDownloadingId] = useState<number | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(null)
    apiFetch<ApplicationDetail>(`/api/admin/permohonan/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(setApplication)
      .catch((caught: unknown) => { if (!(caught instanceof DOMException && caught.name === "AbortError")) setError(caught instanceof Error ? caught.message : "Permohonan gagal dimuat.") })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [id, refreshKey])

  const handleDownload = async (file: ApplicationFile) => {
    setDownloadingId(file.id); setActionError(null)
    try { await downloadFile(`/api/admin/berkas/${file.id}/download`, file.nama_file_asli) }
    catch (caught) { setActionError(caught instanceof Error ? caught.message : "Berkas gagal diunduh.") }
    finally { setDownloadingId(null) }
  }

  const handleApprove = async (event: React.FormEvent) => {
    event.preventDefault(); setActionError(null)
    if (!adminResponse.trim() && !resultFile) { setActionError("Isi jawaban admin atau unggah berkas hasil."); return }
    if (resultFile && (resultFile.size > 20 * 1024 * 1024 || !RESULT_TYPES.includes(resultFile.type))) { setActionError("Berkas hasil harus PDF, DOC, DOCX, XLS, atau XLSX dengan ukuran maksimal 20 MB."); return }
    const body = new FormData()
    if (adminResponse.trim()) body.append("admin_response", adminResponse.trim())
    if (resultFile) body.append("result", resultFile)
    setSubmitting(true)
    try {
      const updated = await apiFetch<ApplicationDetail>(`/api/admin/permohonan/${id}/approve`, { method: "POST", body })
      setApplication(updated); setApproveOpen(false); setAdminResponse(""); setResultFile(null)
    } catch (caught) { setActionError(caught instanceof Error ? caught.message : "Permohonan gagal disetujui.") }
    finally { setSubmitting(false) }
  }

  const handleReject = async (event: React.FormEvent) => {
    event.preventDefault(); setActionError(null)
    if (!rejectionReason.trim()) { setActionError("Alasan penolakan wajib diisi."); return }
    setSubmitting(true)
    try {
      const updated = await apiFetch<ApplicationDetail>(`/api/admin/permohonan/${id}/reject`, { method: "POST", body: JSON.stringify({ rejection_reason: rejectionReason.trim() }) })
      setApplication(updated); setRejectOpen(false); setRejectionReason("")
    } catch (caught) { setActionError(caught instanceof Error ? caught.message : "Permohonan gagal ditolak.") }
    finally { setSubmitting(false) }
  }

  if (loading) return <div className="flex min-h-80 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-blue-700" /><span className="sr-only">Memuat permohonan</span></div>
  if (error || !application) return <div className="p-6 lg:p-8"><ErrorState message={error ?? "Permohonan tidak ditemukan."} onRetry={() => setRefreshKey((value) => value + 1)} /></div>

  const backTo = application.status === "pending" ? "/admin/permohonan/antrian" : "/admin/permohonan/riwayat"
  const inputFiles = application.berkas.filter((file) => file.jenis_berkas === "ktp" || file.jenis_berkas === "tor")
  const resultFiles = application.berkas.filter((file) => file.jenis_berkas === "result")

  return (
    <div className="space-y-6 p-4 sm:p-6 lg:p-8">
      <Button asChild variant="ghost" className="-ml-3"><Link to={backTo}><ArrowLeft className="mr-2 h-4 w-4" />Kembali</Link></Button>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div><div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-bold sm:text-3xl">Detail Permohonan</h1><StatusBadge status={application.status} /></div><p className="mt-2 break-all font-mono text-sm text-slate-500">{application.ticket_number}</p></div>
        {application.status === "pending" && <div className="flex flex-col gap-2 sm:flex-row"><Button onClick={() => { setActionError(null); setApproveOpen(true) }} className="bg-emerald-600 hover:bg-emerald-700"><Check className="mr-2 h-4 w-4" />Setujui</Button><Button variant="destructive" onClick={() => { setActionError(null); setRejectOpen(true) }}><X className="mr-2 h-4 w-4" />Tolak</Button></div>}
      </div>
      {actionError && <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">{actionError}</div>}

      <div className="grid gap-6 xl:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          <Card><CardHeader><CardTitle>Data Pemohon</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2"><DetailItem label="Nama lengkap" value={application.nama_lengkap} /><DetailItem label="NIK" value={application.nik} /><DetailItem label="Pekerjaan" value={application.pekerjaan} /><DetailItem label="Nomor telepon" value={application.no_telpon} /><DetailItem label="Email" value={application.email} /><DetailItem label="Alamat" value={application.alamat} wide /></dl></CardContent></Card>
          <Card><CardHeader><CardTitle>Rincian Permohonan</CardTitle></CardHeader><CardContent><dl className="grid gap-5 sm:grid-cols-2"><DetailItem label="Informasi yang diminta" value={application.rincian_informasi} wide /><DetailItem label="Tujuan penggunaan" value={application.tujuan_penggunaan} wide /><DetailItem label="Cara memperoleh" value={methodLabels[application.cara_memperoleh] ?? application.cara_memperoleh} /><DetailItem label="Cara menerima salinan" value={methodLabels[application.cara_mendapatkan_salinan] ?? application.cara_mendapatkan_salinan} /></dl></CardContent></Card>
          {(application.admin_response || application.rejection_reason || resultFiles.length > 0) && <Card><CardHeader><CardTitle>Hasil Pemrosesan</CardTitle></CardHeader><CardContent className="space-y-5">{application.admin_response && <DetailItem label="Jawaban admin" value={application.admin_response} wide />}{application.rejection_reason && <div className="rounded-lg bg-red-50 p-4"><DetailItem label="Alasan penolakan" value={application.rejection_reason} wide /></div>}{resultFiles.map((file) => <div key={file.id} className="flex flex-col justify-between gap-3 rounded-lg border bg-slate-50 p-4 sm:flex-row sm:items-center"><div className="flex min-w-0 items-center gap-3"><FileText className="h-7 w-7 shrink-0 text-blue-700" /><div className="min-w-0"><p className="truncate text-sm font-medium">{file.nama_file_asli}</p><p className="text-xs text-slate-500">{formatBytes(file.ukuran_file)}</p></div></div><Button variant="outline" size="sm" onClick={() => handleDownload(file)} disabled={downloadingId === file.id}><Download className="mr-2 h-4 w-4" />Unduh</Button></div>)}</CardContent></Card>}
        </div>
        <div className="space-y-6">
          <Card><CardHeader><CardTitle className="text-base">Waktu Pemrosesan</CardTitle></CardHeader><CardContent><dl className="space-y-4"><DetailItem label="Diajukan" value={formatDate(application.created_at, { dateStyle: "long", timeStyle: "short" })} /><DetailItem label="Diproses" value={formatDate(application.processed_at, { dateStyle: "long", timeStyle: "short" })} /><DetailItem label="Diperbarui" value={formatDate(application.updated_at, { dateStyle: "long", timeStyle: "short" })} /></dl></CardContent></Card>
          <Card><CardHeader><CardTitle className="text-base">Dokumen Pemohon</CardTitle></CardHeader><CardContent className="space-y-3">{inputFiles.length === 0 ? <p className="text-sm text-slate-500">Tidak ada dokumen.</p> : inputFiles.map((file) => <div key={file.id} className="rounded-lg border p-3"><p className="truncate text-sm font-medium">{file.jenis_berkas.toUpperCase()} · {file.nama_file_asli}</p><p className="mt-1 text-xs text-slate-500">{formatBytes(file.ukuran_file)}</p><Button className="mt-3 w-full" variant="outline" size="sm" onClick={() => handleDownload(file)} disabled={downloadingId === file.id}><Download className="mr-2 h-4 w-4" />{downloadingId === file.id ? "Mengunduh..." : "Unduh"}</Button></div>)}</CardContent></Card>
        </div>
      </div>

      <Dialog open={approveOpen} onOpenChange={(open) => { if (!submitting) { setApproveOpen(open); setActionError(null) } }}>
        <DialogContent><form onSubmit={handleApprove}><DialogHeader><DialogTitle>Setujui permohonan</DialogTitle><DialogDescription>Berikan jawaban tertulis, unggah satu berkas hasil, atau lengkapi keduanya.</DialogDescription></DialogHeader><div className="space-y-5 py-5"><div className="space-y-2"><label htmlFor="admin-response" className="text-sm font-medium">Jawaban admin (opsional)</label><Textarea id="admin-response" value={adminResponse} onChange={(event) => setAdminResponse(event.target.value)} rows={5} maxLength={20000} /></div><div className="space-y-2"><label htmlFor="result-file" className="text-sm font-medium">Berkas hasil (opsional)</label><Input id="result-file" type="file" accept=".pdf,.doc,.docx,.xls,.xlsx" onChange={(event) => setResultFile(event.target.files?.[0] ?? null)} /><p className="text-xs text-slate-500">PDF, DOC, DOCX, XLS, atau XLSX; maksimal 20 MB.</p></div>{actionError && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">{actionError}</p>}</div><DialogFooter><Button type="button" variant="outline" onClick={() => setApproveOpen(false)} disabled={submitting}>Batal</Button><Button type="submit" className="bg-emerald-600 hover:bg-emerald-700" disabled={submitting}>{submitting ? "Menyimpan..." : "Konfirmasi persetujuan"}</Button></DialogFooter></form></DialogContent>
      </Dialog>
      <Dialog open={rejectOpen} onOpenChange={(open) => { if (!submitting) { setRejectOpen(open); setActionError(null) } }}>
        <DialogContent><form onSubmit={handleReject}><DialogHeader><DialogTitle>Tolak permohonan</DialogTitle><DialogDescription>Alasan penolakan akan ditampilkan kepada pemohon saat mengecek status.</DialogDescription></DialogHeader><div className="space-y-2 py-5"><label htmlFor="rejection-reason" className="text-sm font-medium">Alasan penolakan <span className="text-red-600">*</span></label><Textarea id="rejection-reason" value={rejectionReason} onChange={(event) => setRejectionReason(event.target.value)} rows={5} maxLength={20000} autoFocus />{actionError && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">{actionError}</p>}</div><DialogFooter><Button type="button" variant="outline" onClick={() => setRejectOpen(false)} disabled={submitting}>Batal</Button><Button type="submit" variant="destructive" disabled={submitting}>{submitting ? "Menyimpan..." : "Konfirmasi penolakan"}</Button></DialogFooter></form></DialogContent>
      </Dialog>
    </div>
  )
}
