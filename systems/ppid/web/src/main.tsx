import React, { lazy, Suspense, useEffect, useLayoutEffect } from "react"
import ReactDOM from "react-dom/client"
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom"
import { Toaster } from "@/components/ui/sonner"
import { AuthProvider } from "@/contexts/AuthContext"
import ProtectedRoute from "@/components/ProtectedRoute"
import { LegacyApplicationDetailRedirect, NotFoundPage } from "@/components/RouteHelpers"
import PublicLayout from "@/layouts/PublicLayout"
import "./index.css"

if (typeof window !== "undefined" && "scrollRestoration" in window.history) {
  window.history.scrollRestoration = "manual"
}

export function ScrollToTop() {
  const { pathname, search } = useLocation()

  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    document.documentElement.scrollTop = 0
    document.body.scrollTop = 0
  }, [pathname, search])

  useEffect(() => {
    window.scrollTo(0, 0)
    document.documentElement.scrollTop = 0
    document.body.scrollTop = 0

    const rAfId = requestAnimationFrame(() => {
      window.scrollTo(0, 0)
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    })

    const timerId = setTimeout(() => {
      window.scrollTo(0, 0)
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    }, 100)

    return () => {
      cancelAnimationFrame(rAfId)
      clearTimeout(timerId)
    }
  }, [pathname, search])

  return null
}

const LayoutSidebar = lazy(() => import("@/layouts/LayoutSidebar"))
const HomePage = lazy(() => import("@/pages/public/HomePage"))
const ApplicationFormPage = lazy(() => import("@/pages/public/ApplicationFormPage"))
const ObjectionFormPage = lazy(() => import("@/pages/public/ObjectionFormPage"))
const ApplicationArchivePage = lazy(() => import("@/pages/public/ApplicationArchivePage"))
const StatusCheckPage = lazy(() => import("@/pages/public/StatusCheckPage"))
const LoginPage = lazy(() => import("@/pages/loginPage"))
const AdminDashboardPage = lazy(() => import("@/pages/admin/AdminDashboardPage"))
const AdminApplicationsPage = lazy(() => import("@/pages/admin/AdminApplicationsPage"))
const AdminApplicationDetailPage = lazy(() => import("@/pages/admin/AdminApplicationDetailPage"))
const AdminObjectionsPage = lazy(() => import("@/pages/admin/AdminObjectionsPage"))
const AdminObjectionDetailPage = lazy(() => import("@/pages/admin/AdminObjectionDetailPage"))

const routeLoading = (
  <div className="flex min-h-[50vh] items-center justify-center" role="status">
    <div className="text-center">
      <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-blue-700 border-t-transparent" />
      <p className="mt-3 text-sm text-slate-600">Memuat halaman...</p>
    </div>
  </div>
)

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AuthProvider>
      <BrowserRouter>
        <ScrollToTop />
        <Suspense fallback={routeLoading}>
          <Routes>
          <Route element={<PublicLayout />}>
            <Route index element={<HomePage />} />
            <Route path="permohonan" element={<ApplicationFormPage />} />
            <Route path="keberatan" element={<ObjectionFormPage />} />
            <Route path="data-permohonan" element={<ApplicationArchivePage />} />
            <Route path="cek-status" element={<StatusCheckPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>

          <Route path="/admin/login" element={<LoginPage />} />
          <Route element={<ProtectedRoute />}>
            <Route path="/admin" element={<LayoutSidebar />}>
              <Route index element={<AdminDashboardPage />} />
              <Route path="permohonan/antrian" element={<AdminApplicationsPage mode="queue" />} />
              <Route path="permohonan/riwayat" element={<AdminApplicationsPage mode="history" />} />
              <Route path="permohonan/:id" element={<AdminApplicationDetailPage />} />
              <Route path="keberatan/antrian" element={<AdminObjectionsPage mode="queue" />} />
              <Route path="keberatan/riwayat" element={<AdminObjectionsPage mode="history" />} />
              <Route path="keberatan/:id" element={<AdminObjectionDetailPage />} />
            </Route>
          </Route>

          <Route path="/login" element={<Navigate to="/admin/login" replace />} />
          <Route path="/beranda" element={<Navigate to="/admin" replace />} />
          <Route path="/form/permohonan" element={<Navigate to="/permohonan" replace />} />
          <Route path="/permohonan/buat" element={<Navigate to="/permohonan" replace />} />
          <Route path="/permohonan/antrian" element={<Navigate to="/admin/permohonan/antrian" replace />} />
          <Route path="/permohonan/riwayat" element={<Navigate to="/admin/permohonan/riwayat" replace />} />
          <Route path="/permohonan/detail/:id" element={<LegacyApplicationDetailRedirect />} />
          <Route path="/layanan/keberatan" element={<Navigate to="/keberatan" replace />} />
          <Route path="/layanan/data-permohonan" element={<Navigate to="/data-permohonan" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
      <Toaster position="top-center" richColors />
    </AuthProvider>
  </React.StrictMode>,
)
