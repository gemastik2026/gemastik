import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoginForm } from "@/components/auth/login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string | undefined;
    invitation?: string | undefined;
    logout?: string | undefined;
  }>;
}) {
  const params = await searchParams;
  const errorMessage =
    params.error === "forbidden" || params.error === "workspace-blocked"
      ? "Akun ini tidak memiliki akses ke halaman tersebut."
      : null;

  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Masuk ke Gov-Agent</CardTitle>
          <CardDescription>Gunakan akun administrator Anda.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>Akses ditolak</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
          <LoginForm />
        </CardContent>
      </Card>
    </main>
  );
}
