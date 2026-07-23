import { Navigate, Outlet, useLocation } from "react-router-dom"
import { useAuth } from "@/contexts/AuthContext"

export default function ProtectedRoute() {
  const { isAuthenticated, isLoading } = useAuth()
  const location = useLocation()

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50" role="status">
        <div className="text-center"><div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-blue-700 border-t-transparent" /><p className="mt-3 text-sm text-slate-600">Memeriksa sesi...</p></div>
      </div>
    )
  }

  if (!isAuthenticated) return <Navigate to="/admin/login" state={{ from: location }} replace />
  return <Outlet />
}
