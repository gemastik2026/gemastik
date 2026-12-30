import { LoginCard } from "@/components/auth/login-card";
import { LoginForm } from "@/components/auth/login-form";
import { t } from "@/lib/i18n";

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
    <LoginCard
      title={t("ui.masuk-ke-gov-agent.a38d9169")}
      description={t("ui.gunakan-akun-administrator-anda.10078e84")}
      errorMessage={errorMessage}
    >
      <LoginForm />
    </LoginCard>
  );
}
