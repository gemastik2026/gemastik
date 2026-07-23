import { Link } from "react-router-dom"
import { Archive, ArrowRight, CheckCircle2, ClipboardPenLine, MessageSquareWarning, ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"

const services = [
  {
    title: "Permohonan Informasi",
    text: "Ajukan permintaan informasi publik secara daring dan dapatkan nomor tiket untuk memantau prosesnya.",
    to: "/permohonan",
    icon: ClipboardPenLine,
    eyebrow: "Layanan utama",
  },
  {
    title: "Keberatan Informasi",
    text: "Ajukan keberatan atas pelayanan permohonan informasi sesuai alasan dalam Pasal 35 UU KIP.",
    to: "/keberatan",
    icon: MessageSquareWarning,
    eyebrow: "Hak pemohon",
  },
  {
    title: "Data Permohonan Informasi",
    text: "Telusuri arsip permohonan yang telah selesai diproses tanpa membuka data pribadi pemohon.",
    to: "/data-permohonan",
    icon: Archive,
    eyebrow: "Transparansi publik",
  },
] as const

export default function HomePage() {
  return (
    <>
      <section className="flex min-h-[calc(100vh-4rem)] items-center overflow-hidden bg-gradient-to-br from-blue-950 via-blue-800 to-cyan-700 text-white">
        <div className="mx-auto grid w-full max-w-7xl items-center gap-12 px-4 py-12 sm:px-6 lg:grid-cols-[1.2fr_0.8fr] lg:px-8 lg:py-16">
          <div>
            <p className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-blue-200">Portal Layanan PPID</p>
            <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl lg:text-6xl">Hak atas informasi, dilayani dalam satu portal</h1>
            <p className="mt-6 max-w-2xl text-base leading-7 text-blue-100 sm:text-lg">Ajukan permohonan, sampaikan keberatan, dan lihat data layanan PPID Kabupaten Bojonegoro dengan proses yang mudah dan transparan.</p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button asChild size="lg" className="bg-white text-blue-900 hover:bg-blue-50"><Link to="/permohonan">Ajukan Permohonan <ArrowRight className="ml-2 h-4 w-4" /></Link></Button>
              <Button asChild size="lg" variant="outline" className="border-white/50 bg-transparent text-white hover:bg-white/10 hover:text-white"><Link to="/cek-status">Cek Status</Link></Button>
            </div>
          </div>
          <div className="space-y-4">
            <div className="rounded-2xl border border-white/20 bg-white/10 p-6 backdrop-blur-sm"><ShieldCheck className="h-8 w-8 text-cyan-200" /><p className="mt-4 text-lg font-semibold">Privasi terlindungi</p><p className="mt-1 text-sm leading-6 text-blue-100">Identitas dan dokumen pemohon hanya dapat diakses petugas berwenang.</p></div>
            <div className="rounded-2xl border border-white/20 bg-white/10 p-6 backdrop-blur-sm"><CheckCircle2 className="h-8 w-8 text-cyan-200" /><p className="mt-4 text-lg font-semibold">Proses dapat dipantau</p><p className="mt-1 text-sm leading-6 text-blue-100">Gunakan nomor tiket dan NIK untuk memeriksa perkembangan permohonan.</p></div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-20" aria-labelledby="services-heading">
        <div className="max-w-2xl">
          <p className="text-sm font-semibold uppercase tracking-wider text-slate-500">Layanan PPID</p>
          <h2 id="services-heading" className="mt-2 text-3xl font-bold text-slate-950 sm:text-4xl">Pilih layanan yang Anda perlukan</h2>
          <p className="mt-4 leading-7 text-slate-600">Tiga layanan berikut dirancang untuk memudahkan masyarakat menggunakan hak atas informasi publik.</p>
        </div>
        <div className="mt-10 grid gap-6 lg:grid-cols-3">
          {services.map(({ title, text, to, icon: Icon, eyebrow }) => (
              <article key={title} className="group flex min-h-80 flex-col rounded-2xl border border-slate-200 bg-white p-7 shadow-sm transition duration-200 hover:-translate-y-1 hover:border-slate-300 hover:shadow-lg">
                <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-slate-100 text-slate-700"><Icon className="h-6 w-6" /></div>
                <p className="mt-6 text-xs font-bold uppercase tracking-widest text-slate-500">{eyebrow}</p>
                <h3 className="mt-2 text-2xl font-bold text-slate-950">{title}</h3>
                <p className="mt-3 text-sm leading-6 text-slate-600">{text}</p>
                <Link to={to} className="mt-auto inline-flex items-center pt-7 text-sm font-bold text-slate-700 hover:text-slate-950">Buka layanan <ArrowRight className="ml-2 h-4 w-4 transition-transform group-hover:translate-x-1" /></Link>
              </article>
          ))}
        </div>
      </section>

      <section className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 px-4 py-12 sm:px-6 md:flex-row md:items-center lg:px-8">
          <div><h2 className="text-2xl font-bold">Sudah mengajukan permohonan?</h2><p className="mt-2 text-sm leading-6 text-slate-600">Pantau status dan unduh hasil menggunakan nomor tiket dan NIK.</p></div>
          <Button asChild size="lg" variant="outline"><Link to="/cek-status">Cek status permohonan <ArrowRight className="ml-2 h-4 w-4" /></Link></Button>
        </div>
      </section>
    </>
  )
}
