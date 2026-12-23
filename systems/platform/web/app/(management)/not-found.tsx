import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PageState } from "@/components/admin/page-state";
import { t } from "@/lib/i18n";

export default function ManagementNotFound() {
  return (
    <PageState
      kind="empty"
      title="Halaman tidak ditemukan"
      description="Objek tidak tersedia atau Anda tidak memiliki akses. Tidak ada detail tenant yang ditampilkan."
      action={
        <Button variant="outline" render={<Link href="/login" />}>
          {t("ui.kembali-ke-akses-akun.31d472db")}
        </Button>
      }
    />
  );
}
