import { useState } from "react"
import { Link, NavLink, Outlet, useLocation } from "react-router-dom"
import { Archive, ChevronDown, ClipboardPenLine, Menu, MessageSquareWarning, X } from "lucide-react"
import LogoBojonegoro from "@/assets/Logo-Bojonegoro.png"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

const services = [
  { to: "/permohonan", label: "Permohonan Informasi", description: "Ajukan permintaan informasi publik", icon: ClipboardPenLine, color: "text-blue-700", hover: "focus:bg-blue-50 focus:text-blue-900" },
  { to: "/keberatan", label: "Keberatan Informasi", description: "Ajukan keberatan sesuai UU KIP", icon: MessageSquareWarning, color: "text-red-700", hover: "focus:bg-red-50 focus:text-red-900" },
  { to: "/data-permohonan", label: "Data Permohonan Informasi", description: "Lihat arsip permohonan yang selesai", icon: Archive, color: "text-sky-700", hover: "focus:bg-sky-50 focus:text-sky-900" },
]

export default function PublicLayout() {
  const [open, setOpen] = useState(false)
  const { pathname } = useLocation()
  const serviceActive = services.some((service) => pathname === service.to)

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-950">
      <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <Link to="/" className="flex items-center gap-3" aria-label="Beranda PPID Bojonegoro">
            <img src={LogoBojonegoro} alt="" className="h-10 w-10 object-contain" />
            <div className="leading-tight">
              <span className="block text-[15px] font-bold text-slate-900">PPID Kabupaten Bojonegoro</span>
              <span className="block text-xs text-slate-500">Portal Layanan Informasi Publik Terpadu</span>
            </div>
          </Link>

          <nav className="hidden items-center gap-1 md:flex" aria-label="Navigasi utama">
            <NavLink to="/" end className={({ isActive }) => `rounded-md px-3 py-2 text-sm font-medium transition-colors ${isActive ? "bg-blue-50 text-blue-800" : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"}`}>Beranda</NavLink>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={`inline-flex items-center rounded-md px-3 py-2 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-600 ${serviceActive ? "bg-blue-50 text-blue-800" : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"}`}>
                  Layanan <ChevronDown className="ml-1 h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" className="w-80 p-2">
                {services.map(({ to, label, description, icon: Icon, color, hover }) => (
                  <DropdownMenuItem key={to} asChild className={`cursor-pointer p-0 ${hover}`}>
                    <Link to={to} className="flex w-full items-start gap-3 rounded-md px-3 py-3">
                      <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${color}`} />
                      <span><span className="block text-sm font-semibold text-slate-900">{label}</span><span className="mt-0.5 block text-xs leading-5 text-slate-500">{description}</span></span>
                    </Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <NavLink to="/cek-status" className={({ isActive }) => `rounded-md px-3 py-2 text-sm font-medium transition-colors ${isActive ? "bg-blue-50 text-blue-800" : "text-slate-600 hover:bg-slate-100 hover:text-slate-950"}`}>Cek Status</NavLink>
            <Button asChild variant="outline" className="ml-2"><Link to="/admin/login">Masuk Admin</Link></Button>
          </nav>

          <button type="button" className="rounded-md p-2 text-slate-700 hover:bg-slate-100 md:hidden" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-controls="mobile-navigation" aria-label={open ? "Tutup menu" : "Buka menu"}>
            {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
          </button>
        </div>

        {open && (
          <nav id="mobile-navigation" className="border-t bg-white px-4 py-3 md:hidden" aria-label="Navigasi seluler">
            <div className="mx-auto flex max-w-7xl flex-col gap-1">
              <NavLink to="/" end onClick={() => setOpen(false)} className={({ isActive }) => `rounded-md px-3 py-2 text-sm font-medium ${isActive ? "bg-blue-50 text-blue-800" : "text-slate-700"}`}>Beranda</NavLink>
              <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Layanan</p>
              {services.map(({ to, label, icon: Icon, color }) => <NavLink key={to} to={to} onClick={() => setOpen(false)} className={({ isActive }) => `flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium ${isActive ? "bg-slate-100 text-slate-950" : "text-slate-700"}`}><Icon className={`h-4 w-4 ${color}`} />{label}</NavLink>)}
              <NavLink to="/cek-status" onClick={() => setOpen(false)} className={({ isActive }) => `mt-2 rounded-md px-3 py-2 text-sm font-medium ${isActive ? "bg-blue-50 text-blue-800" : "text-slate-700"}`}>Cek Status</NavLink>
              <NavLink to="/admin/login" onClick={() => setOpen(false)} className="rounded-md px-3 py-2 text-sm font-medium text-slate-700">Masuk Admin</NavLink>
            </div>
          </nav>
        )}
      </header>

      <main className="flex-1"><Outlet /></main>

      <footer className="bg-slate-950 text-slate-300">
        <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:px-6 md:grid-cols-2 lg:px-8">
          <div><p className="font-semibold text-white">PPID Kabupaten Bojonegoro</p><p className="mt-2 max-w-xl text-sm leading-6">Layanan keterbukaan informasi publik yang mudah diakses, transparan, dan dapat dipertanggungjawabkan.</p></div>
          <div className="md:text-right"><p className="text-sm">Portal resmi layanan informasi publik.</p><p className="mt-2 text-xs text-slate-500">© {new Date().getFullYear()} Pemerintah Kabupaten Bojonegoro</p></div>
        </div>
      </footer>
    </div>
  )
}
