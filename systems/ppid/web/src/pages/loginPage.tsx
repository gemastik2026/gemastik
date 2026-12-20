import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { AlertCircle, Eye, EyeOff, LogIn, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { AppHeader } from "@/components/app-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { RouteLoadingState } from "@/components/ProtectedRoute";
import { useAuth } from "@/contexts/AuthContext";

const schema = z.object({
  username: z.string().trim().min(1, "Username wajib diisi"),
  password: z.string().min(1, "Password wajib diisi"),
});

type LoginValues = z.infer<typeof schema>;

function destinationFromState(
  state: unknown,
):
  | { pathname?: string | undefined; search?: string | undefined; hash?: string | undefined }
  | undefined {
  if (typeof state !== "object" || state === null || !("from" in state)) return undefined;
  const from = state["from"];
  if (typeof from !== "object" || from === null) return undefined;
  return {
    pathname:
      "pathname" in from && typeof from["pathname"] === "string" ? from["pathname"] : undefined,
    search: "search" in from && typeof from["search"] === "string" ? from["search"] : undefined,
    hash: "hash" in from && typeof from["hash"] === "string" ? from["hash"] : undefined,
  };
}

export default function LoginPage() {
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { isAuthenticated, isLoading, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = destinationFromState(location.state);
  const destinationUrl = destination?.pathname?.startsWith("/admin")
    ? `${destination.pathname}${destination.search ?? ""}${destination.hash ?? ""}`
    : "/admin";
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: "", password: "" },
  });
  const isBusy = isSubmitting;

  if (isLoading) {
    return <RouteLoadingState label="Memeriksa sesi..." />;
  }

  if (isAuthenticated) {
    return <Navigate to={destinationUrl} replace />;
  }

  const onSubmit = async (values: LoginValues) => {
    setError(null);
    try {
      await login(values.username, values.password);
      void navigate(destinationUrl, { replace: true });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Login gagal. Silakan coba lagi.");
    }
  };

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <AppHeader variant="login" />

      <div className="flex flex-1 items-center justify-center px-4 py-10 md:px-6">
        <Card className="w-full max-w-lg border-border shadow-none">
          <CardHeader className="gap-3 border-b">
            <div className="flex items-center gap-2 text-sm font-medium text-primary">
              <ShieldCheck data-icon="inline-start" />
              Area Administrator
            </div>
            <h1 className="text-2xl leading-tight font-semibold tracking-tight text-primary sm:text-3xl">
              Masuk ke dashboard PPID
            </h1>
            <CardDescription className="text-sm leading-6">
              Gunakan akun admin yang telah disiapkan oleh pengelola sistem.
            </CardDescription>
          </CardHeader>

          <CardContent className="pt-6">
            <form
              onSubmit={(event) => {
                void handleSubmit(onSubmit)(event);
              }}
              noValidate
            >
              <FieldGroup>
                {error ? (
                  <Alert variant="destructive">
                    <AlertCircle />
                    <AlertTitle>Login gagal</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                ) : null}

                <Field data-invalid={Boolean(errors.username)} data-disabled={isBusy}>
                  <FieldLabel htmlFor="admin-username">Username</FieldLabel>
                  <Input
                    id="admin-username"
                    autoComplete="username"
                    aria-invalid={Boolean(errors.username)}
                    disabled={isBusy}
                    autoFocus
                    {...register("username")}
                  />
                  <FieldDescription>
                    Gunakan username administrator yang terdaftar pada sistem.
                  </FieldDescription>
                  <FieldError>{errors.username?.message}</FieldError>
                </Field>

                <Field data-invalid={Boolean(errors.password)} data-disabled={isBusy}>
                  <FieldLabel htmlFor="admin-password">Password</FieldLabel>
                  <div className="relative">
                    <Input
                      id="admin-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      aria-invalid={Boolean(errors.password)}
                      className="pr-11"
                      disabled={isBusy}
                      {...register("password")}
                    />
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground focus-visible:border-ring focus-visible:ring-ring/50 absolute top-1/2 right-1 -translate-y-1/2 rounded-md p-2 outline-none focus-visible:ring-[3px]"
                      onClick={() => {
                        setShowPassword((value) => !value);
                      }}
                      aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                      disabled={isBusy}
                    >
                      {showPassword ? <EyeOff /> : <Eye />}
                    </button>
                  </div>
                  <FieldDescription>
                    Pastikan password dimasukkan sesuai akun administrator Anda.
                  </FieldDescription>
                  <FieldError>{errors.password?.message}</FieldError>
                </Field>

                <Button type="submit" size="lg" className="w-full" disabled={isBusy}>
                  {isSubmitting ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Memproses...
                    </>
                  ) : (
                    <>
                      <LogIn data-icon="inline-start" />
                      Masuk
                    </>
                  )}
                </Button>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
