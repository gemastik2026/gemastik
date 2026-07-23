import { useState } from "react"
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { ArrowLeft, Eye, EyeOff, LogIn } from "lucide-react"
import { z } from "zod"
import logoPPID from "@/assets/logo-PPID-bojonegoro.png"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/contexts/AuthContext"

const schema = z.object({
  username: z.string().trim().min(1, "Username wajib diisi"),
  password: z.string().min(1, "Password wajib diisi"),
})

type LoginValues = z.infer<typeof schema>

export default function LoginPage() {
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { isAuthenticated, isLoading, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<LoginValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: "", password: "" },
  })

  if (!isLoading && isAuthenticated) return <Navigate to="/admin" replace />

  const onSubmit = async (values: LoginValues) => {
    setError(null)
    try {
      await login(values.username, values.password)
      const destination = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname
      navigate(destination?.startsWith("/admin") ? destination : "/admin", { replace: true })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Login gagal. Silakan coba lagi.")
    }
  }

  return (
    <div className="grid min-h-screen bg-slate-100 lg:grid-cols-2">
      <div className="flex flex-col justify-center px-4 py-10 sm:px-8 lg:px-16">
        <div className="mx-auto w-full max-w-md">
          <Link
            to="/"
            className="mb-6 inline-flex items-center gap-2 rounded-lg text-sm font-medium text-slate-600 transition-colors hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <ArrowLeft className="h-4 w-4" />
            Kembali ke Beranda
          </Link>

          <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-sm sm:p-9">
            <div className="mb-8">
              <p className="text-sm font-semibold uppercase tracking-wider text-blue-700">Area Administrator</p>
              <h1 className="mt-2 text-3xl font-bold text-slate-900">Masuk ke dashboard PPID</h1>
              <p className="mt-2 text-sm leading-6 text-slate-600">Gunakan akun admin yang telah disiapkan oleh pengelola sistem.</p>
            </div>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
              {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700" role="alert">{error}</div>}
              <div className="space-y-2">
                <label htmlFor="admin-username" className="text-sm font-medium text-slate-800">Username</label>
                <Input id="admin-username" autoComplete="username" {...register("username")} aria-invalid={Boolean(errors.username)} autoFocus />
                {errors.username && <p className="text-sm text-red-600">{errors.username.message}</p>}
              </div>
              <div className="space-y-2">
                <label htmlFor="admin-password" className="text-sm font-medium text-slate-800">Password</label>
                <div className="relative">
                  <Input id="admin-password" type={showPassword ? "text" : "password"} autoComplete="current-password" className="pr-11" {...register("password")} aria-invalid={Boolean(errors.password)} />
                  <button type="button" className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-2 text-slate-500 hover:text-slate-900" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}>
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {errors.password && <p className="text-sm text-red-600">{errors.password.message}</p>}
              </div>
              <Button type="submit" size="lg" className="w-full bg-blue-700 hover:bg-blue-800" disabled={isSubmitting || isLoading}>
                <LogIn className="mr-2 h-4 w-4" /> {isSubmitting ? "Memproses..." : "Masuk"}
              </Button>
            </form>
          </div>
        </div>
      </div>

      <div className="relative hidden items-center justify-center overflow-hidden bg-gradient-to-br from-blue-950 via-blue-900 to-slate-900 p-12 lg:flex">
        <div className="relative z-10 flex flex-col items-center text-center">
          <div className="flex max-w-md items-center justify-center rounded-3xl bg-white p-8 shadow-2xl ring-1 ring-white/20">
            <img src={logoPPID} alt="PPID Kabupaten Bojonegoro" className="h-auto max-h-72 w-full object-contain" />
          </div>
          <div className="mt-8 max-w-sm">
            <p className="text-sm leading-relaxed text-blue-200/90">
              Portal Pengelola Informasi dan Dokumentasi Pemerintah Kabupaten Bojonegoro.
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
