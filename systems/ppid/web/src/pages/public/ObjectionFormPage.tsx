import { useState } from "react"
import { Link } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { AlertCircle, CheckCircle2, ChevronDown, FileUp, Gavel, Send } from "lucide-react"
import { z } from "zod"
import { apiFetch } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

const OBJECTION_REASONS = [
  "Penolakan atas permintaan informasi berdasarkan alasan pengecualian",
  "Tidak disediakannya informasi berkala",
  "Tidak ditanggapinya permintaan informasi",
  "Permintaan informasi ditanggapi tidak sebagaimana yang diminta",
  "Tidak dipenuhinya permintaan informasi",
  "Pengenaan biaya yang tidak wajar",
  "Penyampaian informasi yang melebihi waktu yang diatur",
] as const

const DECLARATION = "Dengan ini saya menyatakan bahwa informasi yang saya sampaikan adalah benar dan dapat dipertanggungjawabkan. Saya memahami bahwa keberatan ini akan diproses sesuai dengan ketentuan peraturan perundang-undangan yang berlaku."
const SUPPORT_TYPES = ["application/pdf", "image/jpeg", "image/png", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]

const schema = z.object({
  nama_lengkap: z.string().trim().min(2, "Nama lengkap wajib diisi").max(255),
  alamat: z.string().trim().min(5, "Alamat wajib diisi").max(5000),
  no_telpon: z.string().trim().regex(/^\+?[0-9][0-9\s().-]{7,24}$/, "Nomor telepon tidak valid").max(30),
  email: z.string().trim().email("Alamat email tidak valid").max(255),
  nomor_permohonan: z.string().trim().min(3, "Nomor permohonan wajib diisi").max(50),
  jenis_keberatan: z.string().min(1, "Pilih jenis keberatan"),
  alasan_keberatan: z.string().trim().min(10, "Jelaskan alasan keberatan sedikitnya 10 karakter").max(20000),
  kasus_posisi: z.string().trim().min(10, "Jelaskan kasus posisi sedikitnya 10 karakter").max(20000),
  file_pendukung: z.custom<FileList>().optional()
    .refine((files) => !files?.[0] || files[0].size <= 10 * 1024 * 1024, "Ukuran file maksimal 10 MB")
    .refine((files) => !files?.[0] || SUPPORT_TYPES.includes(files[0].type), "File harus berupa PDF, JPG, PNG, DOC, atau DOCX"),
  pernyataan_disetujui: z.boolean().refine(Boolean, "Anda wajib menyetujui pernyataan"),
})

type FormValues = z.infer<typeof schema>
const fieldClass = "space-y-2"
const labelClass = "text-sm font-medium text-slate-800"
const errorClass = "text-sm text-red-700"

const flow = [
  "Ajukan keberatan melalui formulir ini atau meja informasi.",
  "Atasan PPID memberikan tanggapan tertulis paling lambat 20 hari sejak keberatan dicatat dalam register.",
  "Petugas menyampaikan putusan paling lambat 2 hari kerja setelah diterima dari Atasan PPID.",
  "Jika tidak puas, pemohon dapat mengajukan sengketa ke Komisi Informasi paling lambat 14 hari kerja setelah putusan diterima.",
]

export default function ObjectionFormPage() {
  const [ticket, setTicket] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const { register, handleSubmit, reset, setValue, watch, formState: { errors, isSubmitting } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { nama_lengkap: "", alamat: "", no_telpon: "", email: "", nomor_permohonan: "", jenis_keberatan: "", alasan_keberatan: "", kasus_posisi: "", pernyataan_disetujui: false },
  })

  const agreed = watch("pernyataan_disetujui")

  const onSubmit = async (values: FormValues) => {
    setSubmitError(null)
    const body = new FormData()
    body.append("nama_lengkap", values.nama_lengkap)
    body.append("alamat", values.alamat)
    body.append("no_telpon", values.no_telpon)
    body.append("email", values.email)
    body.append("nomor_permohonan", values.nomor_permohonan)
    body.append("jenis_keberatan", values.jenis_keberatan)
    body.append("alasan_keberatan", values.alasan_keberatan)
    body.append("kasus_posisi", values.kasus_posisi)
    body.append("pernyataan_disetujui", String(values.pernyataan_disetujui))
    if (values.file_pendukung?.[0]) body.append("file_pendukung", values.file_pendukung[0])

    try {
      const result = await apiFetch<{ id: number; ticket_number: string; status: string; created_at: string }>("/api/public/keberatan", { method: "POST", body })
      setTicket(result.ticket_number)
      reset()
      window.scrollTo({ top: 0, behavior: "smooth" })
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : "Keberatan gagal dikirim.")
    }
  }

  if (ticket) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <div className="rounded-2xl border border-emerald-200 bg-white p-8 text-center shadow-sm sm:p-12" role="status">
          <CheckCircle2 className="mx-auto h-16 w-16 text-emerald-600" />
          <h1 className="mt-5 text-3xl font-bold">Keberatan berhasil diajukan</h1>
          <p className="mx-auto mt-3 max-w-xl text-slate-600">Simpan nomor registrasi berikut sebagai bukti pengajuan keberatan Anda.</p>
          <div className="mx-auto mt-7 max-w-lg rounded-xl border border-red-200 bg-red-50 px-4 py-5"><p className="text-xs font-semibold uppercase tracking-wider text-red-800">Nomor registrasi keberatan</p><p className="mt-2 break-all font-mono text-2xl font-bold text-slate-950 sm:text-3xl">{ticket}</p></div>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row"><Button asChild><Link to="/">Kembali ke beranda</Link></Button><Button variant="outline" onClick={() => setTicket(null)}>Ajukan keberatan lain</Button></div>
        </div>
      </div>
    )
  }

  return (
    <>
      <section className="bg-gradient-to-r from-red-950 via-red-800 to-rose-700 text-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16"><p className="text-sm font-semibold uppercase tracking-[0.18em] text-red-200">Layanan PPID</p><h1 className="mt-3 text-4xl font-bold sm:text-5xl">Keberatan Informasi</h1><p className="mt-4 max-w-3xl text-base leading-7 text-red-100 sm:text-lg">Sampaikan keberatan atas pelayanan permohonan informasi sesuai Pasal 35 Undang-Undang Keterbukaan Informasi Publik.</p></div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid items-start gap-8 xl:grid-cols-[1fr_360px]">
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-8 rounded-2xl border border-red-100 bg-white p-5 shadow-sm sm:p-8" noValidate>
            {submitError && <div className="flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert"><AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />{submitError}</div>}

            <div className="space-y-5">
              <h2 className="text-xl font-bold text-slate-950"><span className="mr-2 text-red-700">1.</span> Data Pengaju Keberatan</h2>
              <div className="grid gap-5 sm:grid-cols-2"><div className={fieldClass}><label htmlFor="nama_lengkap" className={labelClass}>Nama Lengkap <span className="text-red-600">*</span></label><Input id="nama_lengkap" autoComplete="name" {...register("nama_lengkap")} aria-invalid={Boolean(errors.nama_lengkap)} />{errors.nama_lengkap && <p className={errorClass}>{errors.nama_lengkap.message}</p>}</div><div className={fieldClass}><label htmlFor="no_telpon" className={labelClass}>No. Telepon <span className="text-red-600">*</span></label><Input id="no_telpon" inputMode="tel" autoComplete="tel" {...register("no_telpon")} aria-invalid={Boolean(errors.no_telpon)} />{errors.no_telpon && <p className={errorClass}>{errors.no_telpon.message}</p>}</div></div>
              <div className={fieldClass}><label htmlFor="alamat" className={labelClass}>Alamat <span className="text-red-600">*</span></label><Textarea id="alamat" rows={3} autoComplete="street-address" {...register("alamat")} aria-invalid={Boolean(errors.alamat)} />{errors.alamat && <p className={errorClass}>{errors.alamat.message}</p>}</div>
              <div className={fieldClass}><label htmlFor="email" className={labelClass}>Email <span className="text-red-600">*</span></label><Input id="email" type="email" autoComplete="email" {...register("email")} aria-invalid={Boolean(errors.email)} />{errors.email && <p className={errorClass}>{errors.email.message}</p>}</div>
            </div>

            <div className="border-t border-slate-200 pt-6 space-y-5">
              <h2 className="text-xl font-bold text-slate-950"><span className="mr-2 text-red-700">2.</span> Detail Keberatan</h2>
              <div className={fieldClass}><label htmlFor="nomor_permohonan" className={labelClass}>Nomor Permohonan yang Dikeberatan <span className="text-red-600">*</span></label><Input id="nomor_permohonan" placeholder="Contoh: 001/PPID/VII/2026" {...register("nomor_permohonan")} aria-invalid={Boolean(errors.nomor_permohonan)} /><p className="text-xs leading-5 text-slate-500">Nama lengkap dan email harus sama dengan data pada permohonan tersebut.</p>{errors.nomor_permohonan && <p className={errorClass}>{errors.nomor_permohonan.message}</p>}</div>
              <div className={fieldClass}>
                <label htmlFor="jenis_keberatan" className={labelClass}>Jenis Keberatan (UU KIP Pasal 35) <span className="text-red-600">*</span></label>
                <div className="relative">
                  <select id="jenis_keberatan" {...register("jenis_keberatan")} className="min-h-10 w-full appearance-none rounded-md border border-input bg-transparent pl-3.5 pr-10 py-2 text-sm focus:border-blue-600 focus:outline-none" aria-invalid={Boolean(errors.jenis_keberatan)}>
                    <option value="">Pilih jenis keberatan</option>
                    {OBJECTION_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                </div>
                {errors.jenis_keberatan && <p className={errorClass}>{errors.jenis_keberatan.message}</p>}
              </div>
              <div className="rounded-xl border border-red-100 bg-red-50/60 p-4">
                <p className="text-sm font-semibold text-red-950">Alasan keberatan yang dapat diajukan:</p>
                <div className="mt-3 grid gap-x-6 gap-y-2.5 text-xs leading-5 text-red-950/80 sm:grid-cols-2">
                  <ul className="flex flex-col gap-2.5">
                    {OBJECTION_REASONS.slice(0, Math.ceil(OBJECTION_REASONS.length / 2)).map((reason) => (
                      <li key={reason} className="flex gap-2">
                        <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-red-600" />
                        {reason}
                      </li>
                    ))}
                  </ul>
                  <ul className="flex flex-col gap-2.5">
                    {OBJECTION_REASONS.slice(Math.ceil(OBJECTION_REASONS.length / 2)).map((reason) => (
                      <li key={reason} className="flex gap-2">
                        <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-red-600" />
                        {reason}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              <div className={fieldClass}><label htmlFor="alasan_keberatan" className={labelClass}>Alasan Keberatan <span className="text-red-600">*</span></label><Textarea id="alasan_keberatan" rows={5} {...register("alasan_keberatan")} aria-invalid={Boolean(errors.alasan_keberatan)} />{errors.alasan_keberatan && <p className={errorClass}>{errors.alasan_keberatan.message}</p>}</div>
              <div className={fieldClass}><label htmlFor="kasus_posisi" className={labelClass}>Kasus Posisi <span className="text-red-600">*</span></label><Textarea id="kasus_posisi" rows={5} placeholder="Jelaskan kronologi permohonan dan pelayanan yang Anda terima." {...register("kasus_posisi")} aria-invalid={Boolean(errors.kasus_posisi)} />{errors.kasus_posisi && <p className={errorClass}>{errors.kasus_posisi.message}</p>}</div>
              <div className={fieldClass}><label htmlFor="file_pendukung" className={labelClass}>File Pendukung (opsional)</label><Input id="file_pendukung" type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" {...register("file_pendukung")} aria-invalid={Boolean(errors.file_pendukung)} /><p className="flex items-center gap-1 text-xs text-slate-500"><FileUp className="h-3.5 w-3.5" /> PDF, JPG, PNG, DOC, atau DOCX; maksimal 10 MB.</p>{errors.file_pendukung && <p className={errorClass}>{errors.file_pendukung.message}</p>}</div>
            </div>

            <div className="border-t border-slate-200 pt-6 space-y-4">
              <h2 className="text-xl font-bold text-slate-950"><span className="mr-2 text-red-700">3.</span> Pernyataan</h2>
              <div className={`flex items-start gap-3 rounded-xl border p-4 ${errors.pernyataan_disetujui ? "border-red-300 bg-red-50" : "border-slate-200 bg-slate-50"}`}><Checkbox id="pernyataan_disetujui" checked={agreed} onCheckedChange={(value) => setValue("pernyataan_disetujui", value === true, { shouldValidate: true })} aria-invalid={Boolean(errors.pernyataan_disetujui)} /><label htmlFor="pernyataan_disetujui" className="cursor-pointer text-sm leading-6 text-slate-700">{DECLARATION} <span className="text-red-600">*</span></label></div>
              {errors.pernyataan_disetujui && <p className={errorClass}>{errors.pernyataan_disetujui.message}</p>}
            </div>

            <Button type="submit" size="lg" disabled={isSubmitting} className="w-full bg-red-700 hover:bg-red-800 sm:w-auto"><Send className="mr-2 h-4 w-4" />{isSubmitting ? "Mengirim..." : "Kirim Keberatan"}</Button>
          </form>

          <aside className="rounded-2xl border border-red-200 bg-red-950 p-6 text-white xl:sticky xl:top-24"><Gavel className="h-8 w-8 text-red-300" /><h2 className="mt-4 text-xl font-bold">Alur Keberatan PPID</h2><ol className="mt-6 space-y-5">{flow.map((step, index) => <li key={step} className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-red-600 text-xs font-bold">{index + 1}</span><p className="pt-0.5 text-sm leading-6 text-red-50">{step}</p></li>)}</ol><p className="mt-6 border-t border-red-800 pt-5 text-xs leading-5 text-red-200">Pastikan nomor permohonan dan kronologi yang disampaikan benar agar keberatan dapat diverifikasi dan ditindaklanjuti.</p></aside>
        </div>
      </div>
    </>
  )
}
