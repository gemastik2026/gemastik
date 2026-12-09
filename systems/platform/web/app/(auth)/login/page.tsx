import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { LoginForm } from "@/components/auth/login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    password?: string;
    invitation?: string;
    logout?: string;
  }>;
}) {
  const params = await searchParams;
  if (params.invitation) {
    redirect(`/update-password?invitation=${encodeURIComponent(params.invitation)}`);
  }
  const errorMessage =
    params.error === "invalid-link"
      ? "Tautan undangan atau pemulihan tidak valid atau sudah kedaluwarsa. Minta tautan baru."
      : params.error === "forbidden" || params.error === "workspace-blocked"
        ? "Akun ini tidak memiliki akses ke halaman tersebut."
        : null;
  const successMessage =
    params.password === "updated"
      ? "Password berhasil diperbarui. Silakan masuk."
      : null;
  const message = errorMessage ?? successMessage;
  const alertTitle =
    params.error === "invalid-link"
      ? "Tautan tidak valid"
      : errorMessage
        ? "Akses ditolak"
        : "Password diperbarui";

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Masuk ke Gov-Agent</CardTitle>
          <CardDescription>Gunakan akun undangan administrator Anda.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {message ? (
            <Alert variant={errorMessage ? "destructive" : "default"}>
              <AlertTitle>{alertTitle}</AlertTitle>
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          ) : null}
          <LoginForm />
        </CardContent>
        <CardFooter>
          <Link className="text-primary underline-offset-4 hover:underline" href="/reset-password">
            Lupa password?
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
