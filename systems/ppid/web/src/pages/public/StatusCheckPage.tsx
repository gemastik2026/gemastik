import { useState } from "react"
import { Download, FileCheck2, Search, ClipboardList } from "lucide-react"
import { apiFetch, downloadFile, formatBytes, formatDate } from "@/lib/api"
import type { ApplicationStatus, PublicApplicationStatus } from "@/types/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const statusLabels: Record<ApplicationStatus, { label: string; className: string }> = {
  pending: { label: "Menunggu diproses", className: "bg-amber-100 text-amber-800" },
  approved: { label: "Disetujui", className: "bg-emerald-100 text-emerald-800" },
  rejected: { label: "Ditolak", className: "bg-red-100 text-red-800" },
}

const flow = [
  "Masukkan nomor tiket yang Anda terima saat mengajukan permohonan.",
  "Masukkan NIK 16 digit yang digunakan saat registrasi permohonan.",
  "Lihat status permohonan: Menunggu, Disetujui, atau Ditolak.",
  "Unduh berkas hasil jika permohonan telah disetujui oleh PPID.",
]

export default function StatusCheckPage() {
  const [ticketNumber, setTicketNumber] = useState("")
  const [nik, setNik] = useState("")
  const [result, setResult] = useState<PublicApplicationStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [downloading, setDownloading] = useState(false)

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    setResult(null)
    if (!ticketNumber.trim() || !/^\d{16}$/.test(nik)) {
      setError("Masukkan nomor tiket dan NIK 16 digit dengan benar.")
      return
    }
    setLoading(true)
    try {
      const data = await apiFetch<PublicApplicationStatus>("/api/public/permohonan/status", {
        method: "POST",
        body: JSON.stringify({ ticket_number: ticketNumber.trim(), nik }),
      })
      setResult(data)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Status permohonan tidak dapat diperiksa.")
    } finally {
      setLoading(false)
    }
  }

  const handleDownload = async () => {
    if (!result?.result_file) return
    setDownloading(true)
    setError(null)
    try {
      await downloadFile(
        `/api/public/permohonan/hasil/${result.result_file.id}/download`,
        result.result_file.nama_file_asli,
        { method: "POST", body: JSON.stringify({ ticket_number: ticketNumber.trim(), nik }) },
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Berkas hasil gagal diunduh.")
    } finally {
      setDownloading(false)
    }
  }

  return (
    <>
      <section className="bg-gradient-to-r from-blue-950 via-blue-800 to-cyan-700 text-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16"><p className="text-sm font-semibold uppercase tracking-[0.18em] text-blue-200">Pelacakan Permohonan</p><h1 className="mt-3 text-4xl font-bold sm:text-5xl">Cek Status Permohonan</h1><p className="mt-4 max-w-3xl text-base leading-7 text-blue-100 sm:text-lg">Masukkan nomor tiket dan NIK yang digunakan saat mengajukan permohonan untuk memeriksa status dan mengunduh hasil.</p></div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid items-start gap-8 xl:grid-cols-[1fr_360px]">
          <div className="space-y-8">
            <form onSubmit={handleSubmit} className="space-y-5 rounded-2xl border border-blue-100 bg-white p-5 shadow-sm sm:p-8" noValidate>
              <div className="space-y-5">
                <h2 className="text-xl font-bold text-slate-950"><span className="mr-2 text-blue-700">1.</span> Data Verifikasi</h2>
                <div className="space-y-2">
                  <label htmlFor="ticket-number" className="text-sm font-medium text-slate-800">Nomor tiket <span className="text-red-600">*</span></label>
                  <Input id="ticket-number" value={ticketNumber} onChange={(event) => setTicketNumber(event.target.value)} placeholder="Contoh: 001/PPID/VII/2026" autoComplete="off" />
                </div>
                <div className="space-y-2">
                  <label htmlFor="tracking-nik" className="text-sm font-medium text-slate-800">NIK <span className="text-red-600">*</span></label>
                  <Input id="tracking-nik" value={nik} onChange={(event) => setNik(event.target.value.replace(/\D/g, ""))} inputMode="numeric" maxLength={16} autoComplete="off" />
                </div>
              </div>

              {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">{error}</div>}
              <Button type="submit" size="lg" disabled={loading} className="w-full bg-blue-700 hover:bg-blue-800 sm:w-auto"><Search className="mr-2 h-4 w-4" />{loading ? "Memeriksa..." : "Cek Status"}</Button>
              <p className="text-xs leading-5 text-slate-500">Data Anda digunakan hanya untuk memverifikasi akses terhadap permohonan.</p>
            </form>

            {result && (
              <section className="rounded-2xl border border-blue-100 bg-white p-6 shadow-sm sm:p-8" aria-live="polite">
                <div className="flex flex-col justify-between gap-3 border-b pb-5 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Nomor tiket</p>
                    <p className="mt-1 break-all font-mono text-lg font-bold">{result.ticket_number}</p>
                  </div>
                  <span className={`w-fit rounded-full px-3 py-1 text-sm font-semibold ${statusLabels[result.status].className}`}>{statusLabels[result.status].label}</span>
                </div>
                <dl className="mt-5 grid gap-5 text-sm">
                  <div><dt className="font-medium text-slate-500">Informasi yang diminta</dt><dd className="mt-1 whitespace-pre-wrap leading-6 text-slate-900">{result.rincian_informasi}</dd></div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div><dt className="font-medium text-slate-500">Tanggal pengajuan</dt><dd className="mt-1">{formatDate(result.created_at)}</dd></div>
                    <div><dt className="font-medium text-slate-500">Tanggal diproses</dt><dd className="mt-1">{formatDate(result.processed_at)}</dd></div>
                  </div>
                  {result.admin_response && <div><dt className="font-medium text-slate-500">Jawaban PPID</dt><dd className="mt-1 whitespace-pre-wrap leading-6">{result.admin_response}</dd></div>}
                  {result.rejection_reason && <div className="rounded-lg bg-red-50 p-4"><dt className="font-medium text-red-800">Alasan penolakan</dt><dd className="mt-1 whitespace-pre-wrap leading-6 text-red-900">{result.rejection_reason}</dd></div>}
                </dl>
                {result.result_file && (
                  <div className="mt-6 flex flex-col justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 sm:flex-row sm:items-center">
                    <div className="flex min-w-0 items-center gap-3">
                      <FileCheck2 className="h-8 w-8 shrink-0 text-emerald-700" />
                      <div className="min-w-0"><p className="truncate text-sm font-semibold">{result.result_file.nama_file_asli}</p><p className="text-xs text-slate-500">{formatBytes(result.result_file.ukuran_file)}</p></div>
                    </div>
                    <Button onClick={handleDownload} disabled={downloading} className="shrink-0"><Download className="mr-2 h-4 w-4" /> {downloading ? "Mengunduh..." : "Unduh hasil"}</Button>
                  </div>
                )}
              </section>
            )}
          </div>

          <aside className="rounded-2xl border border-blue-200 bg-blue-950 p-6 text-white xl:sticky xl:top-24"><ClipboardList className="h-8 w-8 text-blue-300" /><h2 className="mt-4 text-xl font-bold">Cara Cek Status</h2><ol className="mt-6 space-y-5">{flow.map((step, index) => <li key={step} className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold">{index + 1}</span><p className="pt-0.5 text-sm leading-6 text-blue-50">{step}</p></li>)}</ol><p className="mt-6 border-t border-blue-800 pt-5 text-xs leading-5 text-blue-200">Pastikan Anda menggunakan nomor tiket dan NIK yang sama dengan saat mengajukan permohonan.</p></aside>
        </div>
      </div>
    </>
  )
}
