import { Link, Navigate, useParams } from "react-router-dom"

export function LegacyApplicationDetailRedirect() {
  const { id } = useParams()
  return <Navigate to={id ? `/admin/permohonan/${id}` : "/admin/permohonan/antrian"} replace />
}

export function NotFoundPage() {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-2xl flex-col items-center justify-center px-4 text-center">
      <p className="text-sm font-semibold uppercase tracking-wider text-blue-700">404</p>
      <h1 className="mt-2 text-3xl font-bold">Halaman tidak ditemukan</h1>
      <p className="mt-3 text-slate-600">Alamat yang Anda buka tidak tersedia atau telah dipindahkan.</p>
      <Link to="/" className="mt-6 rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800">Kembali ke beranda</Link>
    </div>
  )
}
