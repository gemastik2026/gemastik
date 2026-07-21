import Link from "next/link";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export default function ResetPasswordPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Atur ulang password</CardTitle>
          <CardDescription>Masukkan email akun administrator Anda.</CardDescription>
        </CardHeader>
        <CardContent><ResetPasswordForm /></CardContent>
        <CardFooter>
          <Link className="text-primary underline-offset-4 hover:underline" href="/login">
            Kembali ke login
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
