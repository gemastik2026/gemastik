import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { UpdatePasswordForm } from "@/components/auth/update-password-form";

function invitationId(value: string | undefined) {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : undefined;
}

export default async function UpdatePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ invitation?: string }>;
}) {
  const params = await searchParams;
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Buat password</CardTitle>
          <CardDescription>Gunakan setidaknya 12 karakter untuk mengamankan akun Anda.</CardDescription>
        </CardHeader>
        <CardContent><UpdatePasswordForm invitationId={invitationId(params.invitation)} /></CardContent>
      </Card>
    </main>
  );
}
