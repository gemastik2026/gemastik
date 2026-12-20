"use client";

import { Button } from "@/components/ui/button";
import { PageState } from "@/components/admin/page-state";

export default function ManagementError({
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
          Coba lagi
        </Button>
      }
    />
  );
}
