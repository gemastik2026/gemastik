import { PageHeader } from "@/components/admin/page-header";
import { InstitutionCollection } from "@/components/institutions/institution-collection";
import { InstitutionForm } from "@/components/institutions/institution-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { PLATFORM_PAGE_SIZE, parsePageParam } from "@/lib/management/pagination";
import { queryInstitutions, type InstitutionQuery } from "@/lib/institutions/queries";
import { t } from "@/lib/i18n";

export default async function PlatformInstitutionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    search?: string | undefined;
    status?: string | undefined;
    page?: string | undefined;
    cursor?: string | undefined;
  }>;
}) {
  const params = await searchParams;
  const query: InstitutionQuery = { page: parsePageParam(params.page), limit: PLATFORM_PAGE_SIZE };
  if (params.search) query.search = params.search;
  if (params.status === "active" || params.status === "inactive") query.status = params.status;

  const result = await queryInstitutions(query);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Instansi"
        description="Kelola instansi pemerintah dan akses adminnya."
        action={
          <Dialog>
            <DialogTrigger render={<Button />}>{t("ui.buat-instansi.a7dd8526")}</DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("ui.buat-instansi.a7dd8526")}</DialogTitle>
                <DialogDescription>
                  {t("ui.tambahkan-instansi-sebelum-mengu.c2da15cc")}
                </DialogDescription>
              </DialogHeader>
              <InstitutionForm />
            </DialogContent>
          </Dialog>
        }
      />
      <InstitutionCollection
        items={result.items}
        query={query}
        page={result.page}
        pageSize={result.pageSize}
        totalItems={result.totalItems}
      />
    </div>
  );
}
