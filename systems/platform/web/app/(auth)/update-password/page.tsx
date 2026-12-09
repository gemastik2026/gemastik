import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { UpdatePasswordForm } from "@/components/auth/update-password-form";

function token(value: string | undefined) {
  return value && value.length >= 16 && value.length <= 512 ? value : undefined;
}

export default async function UpdatePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ invitation?: string; token?: string }>;
}) {
  const params = await searchParams;
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Buat password</CardTitle>
          <CardDescription>Gunakan setidaknya 12 karakter untuk mengamankan akun Anda.</CardDescription>
        </CardHeader>
        <CardContent>
          <UpdatePasswordForm
            invitationToken={token(params.invitation)}
            resetToken={token(params.token)}
          />
        </CardContent>
      </Card>
    </main>
  );
}
