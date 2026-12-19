import React, { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/contexts/AuthProvider";
import { useAuth } from "@/contexts/AuthContext";
import ProtectedRoute, { RouteLoadingState } from "@/components/ProtectedRoute";
import { LegacyApplicationDetailRedirect } from "@/components/RouteHelpers";
import "./index.css";

if (typeof window !== "undefined" && "scrollRestoration" in window.history) {
  window.history.scrollRestoration = "manual";
}

export function ScrollToTop() {
  const { pathname, search } = useLocation();

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [pathname, search]);

  useEffect(() => {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;

    const rAfId = requestAnimationFrame(() => {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    });

    const timerId = setTimeout(() => {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    }, 100);

    return () => {
      cancelAnimationFrame(rAfId);
      clearTimeout(timerId);
    };
  }, [pathname, search]);

  return null;
}

const LayoutSidebar = lazy(() => import("@/layouts/LayoutSidebar"));
const LoginPage = lazy(() => import("@/pages/loginPage"));
const AdminDashboardPage = lazy(() => import("@/pages/admin/AdminDashboardPage"));
const AdminApplicationsPage = lazy(() => import("@/pages/admin/AdminApplicationsPage"));
const AdminApplicationDetailPage = lazy(() => import("@/pages/admin/AdminApplicationDetailPage"));
const AdminObjectionsPage = lazy(() => import("@/pages/admin/AdminObjectionsPage"));
const AdminObjectionDetailPage = lazy(() => import("@/pages/admin/AdminObjectionDetailPage"));

function RootRedirect() {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) return <RouteLoadingState label="Memeriksa sesi..." />;

  return <Navigate to={isAuthenticated ? "/admin" : "/admin/login"} replace />;
}

const routeLoading = <RouteLoadingState label="Memuat halaman..." />;

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />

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
      <Route path="/form/permohonan" element={<Navigate to="/" replace />} />
      <Route path="/permohonan/buat" element={<Navigate to="/" replace />} />
      <Route
        path="/permohonan/antrian"
        element={<Navigate to="/admin/permohonan/antrian" replace />}
      />
      <Route
        path="/permohonan/riwayat"
        element={<Navigate to="/admin/permohonan/riwayat" replace />}
      />
      <Route path="/permohonan/detail/:id" element={<LegacyApplicationDetailRedirect />} />
      <Route path="/layanan/keberatan" element={<Navigate to="/" replace />} />
      <Route path="/layanan/data-permohonan" element={<Navigate to="/" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <React.StrictMode>
      <AuthProvider>
        <BrowserRouter>
          <ScrollToTop />
          <Suspense fallback={routeLoading}>
            <AppRoutes />
          </Suspense>
        </BrowserRouter>
        <Toaster position="top-center" richColors />
      </AuthProvider>
    </React.StrictMode>
  );
}

const rootElement = document.getElementById("root");

if (rootElement) {
  ReactDOM.createRoot(rootElement).render(<App />);
}
