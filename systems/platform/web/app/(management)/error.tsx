"use client";

import { Button } from "@/components/ui/button";
import { PageState } from "@/components/admin/page-state";
import { t } from "@/lib/i18n";

export default function ManagementError({
  error: _error,
  reset,
}: {
  error: Error & { digest?: string | undefined };
  reset: () => void;
}) {
  return (
    <PageState
      kind="error"
      title="Halaman tidak dapat dimuat"
      description="Data yang terakhir berhasil dimuat tidak diubah. Coba muat ulang; jika masalah berlanjut, periksa status layanan."
      action={
        <Button type="button" variant="outline" onClick={reset}>
          {t("ui.coba-lagi.3a4d28a1")}
        </Button>
      }
    />
  );
}
