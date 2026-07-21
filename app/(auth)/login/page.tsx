import Link from "next/link";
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
  searchParams: Promise<{ error?: string; password?: string }>;
}) {
  const params = await searchParams;
  const message =
    params.error === "forbidden" || params.error === "workspace-blocked"
      ? "Akun ini tidak memiliki akses ke halaman tersebut."
      : params.password === "updated"
        ? "Password berhasil diperbarui. Silakan masuk."
        : null;

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Masuk ke Gov-Agent</CardTitle>
          <CardDescription>Gunakan akun undangan administrator Anda.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {message ? (
            <Alert variant={params.error ? "destructive" : "default"}>
              <AlertTitle>{params.error ? "Akses ditolak" : "Password diperbarui"}</AlertTitle>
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
