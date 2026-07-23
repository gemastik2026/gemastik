import { useState } from "react"
import { Link } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { AlertCircle, CheckCircle2, ChevronDown, ClipboardCheck, FileUp, Send } from "lucide-react"
import { z } from "zod"
import { apiFetch } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

const KTP_TYPES = ["image/jpeg", "image/png", "application/pdf"]
const TOR_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]

const schema = z.object({
  nama_lengkap: z.string().trim().min(2, "Nama lengkap wajib diisi").max(200),
  nik: z.string().regex(/^\d{16}$/, "NIK harus terdiri dari 16 digit"),
  alamat: z.string().trim().min(5, "Alamat wajib diisi").max(1000),
  pekerjaan: z.string().trim().min(2, "Pekerjaan wajib diisi").max(200),
  no_telpon: z.string().regex(/^\d{8,15}$/, "Nomor telepon harus terdiri dari 8–15 digit"),
  email: z.string().trim().email("Alamat email tidak valid").max(255),
  rincian_informasi: z.string().trim().min(10, "Jelaskan informasi yang diminta sedikitnya 10 karakter").max(5000),
  tujuan_penggunaan: z.string().trim().min(5, "Tujuan penggunaan wajib diisi").max(3000),
  cara_memperoleh: z.string().min(1, "Pilih cara memperoleh informasi"),
  cara_mendapatkan_salinan: z.string().min(1, "Pilih cara menerima salinan"),
  ktp: z.custom<FileList>((value) => value instanceof FileList && value.length === 1, "KTP wajib diunggah")
    .refine((files) => !files?.[0] || files[0].size <= 5 * 1024 * 1024, "Ukuran KTP maksimal 5 MB")
    .refine((files) => !files?.[0] || KTP_TYPES.includes(files[0].type), "KTP harus berupa JPG, PNG, atau PDF"),
  tor: z.custom<FileList>().optional()
    .refine((files) => !files?.[0] || files[0].size <= 10 * 1024 * 1024, "Ukuran ToR maksimal 10 MB")
    .refine((files) => !files?.[0] || TOR_TYPES.includes(files[0].type), "ToR harus berupa PDF, DOC, atau DOCX"),
})

type FormValues = z.infer<typeof schema>

const fieldClass = "space-y-2"
const labelClass = "text-sm font-medium text-slate-800"
const errorClass = "text-sm text-red-600"

const flow = [
  "Isi formulir dengan data yang benar dan lengkap, termasuk unggah KTP.",
  "Simpan nomor tiket yang diberikan setelah formulir berhasil dikirim.",
  "Pantau status permohonan menggunakan nomor tiket dan NIK Anda.",
  "Unduh hasil informasi setelah permohonan disetujui oleh PPID.",
]

export default function ApplicationFormPage() {
  const [ticket, setTicket] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      nama_lengkap: "",
      nik: "",
      alamat: "",
      pekerjaan: "",
      no_telpon: "",
      email: "",
      rincian_informasi: "",
      tujuan_penggunaan: "",
      cara_memperoleh: "",
      cara_mendapatkan_salinan: "",
    },
  })

  const onSubmit = async (values: FormValues) => {
    setSubmitError(null)
    const body = new FormData()
    Object.entries(values).forEach(([key, value]) => {
      if (key === "ktp" || key === "tor") return
      body.append(key, String(value))
    })
    body.append("ktp", values.ktp[0])
    if (values.tor?.[0]) body.append("tor", values.tor[0])

    try {
      const result = await apiFetch<{ id: number; ticket_number: string; status: string; created_at: string }>("/api/public/permohonan", {
        method: "POST",
        body,
      })
      setTicket(result.ticket_number)
      reset()
      window.scrollTo({ top: 0, behavior: "smooth" })
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : "Permohonan gagal dikirim.")
    }
  }

  if (ticket) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <div className="rounded-2xl border border-emerald-200 bg-white p-8 text-center shadow-sm sm:p-12" role="status">
          <CheckCircle2 className="mx-auto h-16 w-16 text-emerald-600" />
          <h1 className="mt-5 text-3xl font-bold">Permohonan berhasil dikirim</h1>
          <p className="mx-auto mt-3 max-w-xl text-slate-600">Simpan nomor tiket berikut. Anda memerlukannya bersama NIK untuk memeriksa status dan mengunduh hasil.</p>
          <div className="mx-auto mt-7 max-w-lg rounded-xl border border-blue-200 bg-blue-50 px-4 py-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-800">Nomor tiket</p>
            <p className="mt-2 break-all font-mono text-2xl font-bold text-slate-950 sm:text-3xl">{ticket}</p>
          </div>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Button asChild><Link to="/cek-status">Cek status</Link></Button>
            <Button variant="outline" onClick={() => setTicket(null)}>Ajukan permohonan lain</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      <section className="bg-gradient-to-r from-blue-950 via-blue-800 to-cyan-700 text-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16"><p className="text-sm font-semibold uppercase tracking-[0.18em] text-blue-200">Layanan PPID</p><h1 className="mt-3 text-4xl font-bold sm:text-5xl">Permohonan Informasi</h1><p className="mt-4 max-w-3xl text-base leading-7 text-blue-100 sm:text-lg">Ajukan permohonan informasi publik dengan mengisi formulir berikut. NIK Anda akan digunakan bersama nomor tiket untuk mengakses status permohonan.</p></div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid items-start gap-8 xl:grid-cols-[1fr_360px]">
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-8 rounded-2xl border border-blue-100 bg-white p-5 shadow-sm sm:p-8" noValidate>
            {submitError && <div className="flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert"><AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />{submitError}</div>}

            <div className="space-y-5">
              <h2 className="text-xl font-bold text-slate-950"><span className="mr-2 text-blue-700">1.</span> Data Pemohon</h2>
              <div className="grid gap-5 sm:grid-cols-2">
                <div className={fieldClass}>
                  <label htmlFor="nama_lengkap" className={labelClass}>Nama lengkap <span className="text-red-600">*</span></label>
                  <Input id="nama_lengkap" autoComplete="name" {...register("nama_lengkap")} aria-invalid={Boolean(errors.nama_lengkap)} />
                  {errors.nama_lengkap && <p className={errorClass}>{errors.nama_lengkap.message}</p>}
                </div>
                <div className={fieldClass}>
                  <label htmlFor="nik" className={labelClass}>NIK <span className="text-red-600">*</span></label>
                  <Input id="nik" inputMode="numeric" maxLength={16} {...register("nik", { onChange: (event) => { event.target.value = event.target.value.replace(/\D/g, "") } })} aria-invalid={Boolean(errors.nik)} />
                  {errors.nik && <p className={errorClass}>{errors.nik.message}</p>}
                </div>
              </div>
              <div className={fieldClass}>
                <label htmlFor="alamat" className={labelClass}>Alamat <span className="text-red-600">*</span></label>
                <Textarea id="alamat" rows={3} autoComplete="street-address" {...register("alamat")} aria-invalid={Boolean(errors.alamat)} />
                {errors.alamat && <p className={errorClass}>{errors.alamat.message}</p>}
              </div>
              <div className="grid gap-5 sm:grid-cols-2">
                <div className={fieldClass}>
                  <label htmlFor="pekerjaan" className={labelClass}>Pekerjaan <span className="text-red-600">*</span></label>
                  <Input id="pekerjaan" {...register("pekerjaan")} aria-invalid={Boolean(errors.pekerjaan)} />
                  {errors.pekerjaan && <p className={errorClass}>{errors.pekerjaan.message}</p>}
                </div>
                <div className={fieldClass}>
                  <label htmlFor="no_telpon" className={labelClass}>Nomor telepon <span className="text-red-600">*</span></label>
                  <Input id="no_telpon" inputMode="tel" autoComplete="tel" {...register("no_telpon", { onChange: (event) => { event.target.value = event.target.value.replace(/\D/g, "") } })} aria-invalid={Boolean(errors.no_telpon)} />
                  {errors.no_telpon && <p className={errorClass}>{errors.no_telpon.message}</p>}
                </div>
              </div>
              <div className={fieldClass}>
                <label htmlFor="email" className={labelClass}>Email <span className="text-red-600">*</span></label>
                <Input id="email" type="email" autoComplete="email" {...register("email")} aria-invalid={Boolean(errors.email)} />
                {errors.email && <p className={errorClass}>{errors.email.message}</p>}
              </div>
              <div className="grid gap-5 sm:grid-cols-2">
                <div className={fieldClass}>
                  <label htmlFor="ktp" className={labelClass}>KTP/identitas <span className="text-red-600">*</span></label>
                  <Input id="ktp" type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf" {...register("ktp")} aria-invalid={Boolean(errors.ktp)} />
                  <p className="flex items-center gap-1 text-xs text-slate-500"><FileUp className="h-3.5 w-3.5" /> JPG, PNG, atau PDF; maksimal 5 MB.</p>
                  {errors.ktp && <p className={errorClass}>{errors.ktp.message}</p>}
                </div>
                <div className={fieldClass}>
                  <label htmlFor="tor" className={labelClass}>KAK/ToR (opsional)</label>
                  <Input id="tor" type="file" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" {...register("tor")} aria-invalid={Boolean(errors.tor)} />
                  <p className="flex items-center gap-1 text-xs text-slate-500"><FileUp className="h-3.5 w-3.5" /> PDF, DOC, atau DOCX; maksimal 10 MB.</p>
                  {errors.tor && <p className={errorClass}>{errors.tor.message}</p>}
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-6 space-y-5">
              <h2 className="text-xl font-bold text-slate-950"><span className="mr-2 text-blue-700">2.</span> Rincian Permohonan</h2>
              <div className={fieldClass}>
                <label htmlFor="rincian_informasi" className={labelClass}>Informasi yang diminta <span className="text-red-600">*</span></label>
                <Textarea id="rincian_informasi" rows={5} {...register("rincian_informasi")} aria-invalid={Boolean(errors.rincian_informasi)} />
                {errors.rincian_informasi && <p className={errorClass}>{errors.rincian_informasi.message}</p>}
              </div>
              <div className={fieldClass}>
                <label htmlFor="tujuan_penggunaan" className={labelClass}>Tujuan penggunaan <span className="text-red-600">*</span></label>
                <Textarea id="tujuan_penggunaan" rows={4} {...register("tujuan_penggunaan")} aria-invalid={Boolean(errors.tujuan_penggunaan)} />
                {errors.tujuan_penggunaan && <p className={errorClass}>{errors.tujuan_penggunaan.message}</p>}
              </div>
              <div className="grid gap-5 sm:grid-cols-2">
                <div className={fieldClass}>
                  <label htmlFor="cara_memperoleh" className={labelClass}>Cara memperoleh <span className="text-red-600">*</span></label>
                  <div className="relative">
                    <select id="cara_memperoleh" {...register("cara_memperoleh")} className="min-h-10 w-full appearance-none rounded-md border border-input bg-transparent pl-3.5 pr-10 py-2 text-sm focus:border-blue-600 focus:outline-none" aria-invalid={Boolean(errors.cara_memperoleh)}>
                      <option value="">Pilih cara memperoleh</option>
                      <option value="melihat_membaca">Melihat/membaca</option>
                      <option value="mendengarkan">Mendengarkan</option>
                      <option value="salinan">Memperoleh salinan</option>
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  </div>
                  {errors.cara_memperoleh && <p className={errorClass}>{errors.cara_memperoleh.message}</p>}
                </div>
                <div className={fieldClass}>
                  <label htmlFor="cara_mendapatkan_salinan" className={labelClass}>Cara menerima salinan <span className="text-red-600">*</span></label>
                  <div className="relative">
                    <select id="cara_mendapatkan_salinan" {...register("cara_mendapatkan_salinan")} className="min-h-10 w-full appearance-none rounded-md border border-input bg-transparent pl-3.5 pr-10 py-2 text-sm focus:border-blue-600 focus:outline-none" aria-invalid={Boolean(errors.cara_mendapatkan_salinan)}>
                      <option value="">Pilih cara menerima</option>
                      <option value="ambil_langsung">Mengambil langsung</option>
                      <option value="email">Email</option>
                      <option value="pos">Pos</option>
                      <option value="kurir">Kurir</option>
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  </div>
                  {errors.cara_mendapatkan_salinan && <p className={errorClass}>{errors.cara_mendapatkan_salinan.message}</p>}
                </div>
              </div>
            </div>

            <Button type="submit" size="lg" disabled={isSubmitting} className="w-full bg-blue-700 hover:bg-blue-800 sm:w-auto"><Send className="mr-2 h-4 w-4" />{isSubmitting ? "Mengirim..." : "Kirim Permohonan"}</Button>
          </form>

          <aside className="rounded-2xl border border-blue-200 bg-blue-950 p-6 text-white xl:sticky xl:top-24"><ClipboardCheck className="h-8 w-8 text-blue-300" /><h2 className="mt-4 text-xl font-bold">Sebelum Mengirim</h2><ol className="mt-6 space-y-5">{flow.map((step, index) => <li key={step} className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold">{index + 1}</span><p className="pt-0.5 text-sm leading-6 text-blue-50">{step}</p></li>)}</ol><p className="mt-6 border-t border-blue-800 pt-5 text-xs leading-5 text-blue-200">Pastikan identitas jelas dan masih berlaku. Jelaskan informasi secara spesifik agar mudah ditindaklanjuti.</p></aside>
        </div>
      </div>
    </>
  )
}
