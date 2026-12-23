import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { StatusBadge } from "@/components/admin/status-badge";
import { InstitutionAdminForm } from "@/components/institutions/institution-admin-form";
import { InstitutionLogoForm } from "@/components/institutions/institution-logo-form";
import { MemberTable } from "@/components/institutions/member-table";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getPlatformInstitutionDetail } from "@/lib/institutions/service";
import { paginationHref, parsePageParam } from "@/lib/management/pagination";
import { t } from "@/lib/i18n";

export default async function InstitutionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ institutionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionId }, raw] = await Promise.all([params, searchParams]);
  const membersPage = parsePageParam(raw["membersPage"]);
  const detail = await getPlatformInstitutionDetail(institutionId, { membersPage });
  if (!detail) notFound();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={detail.institution.name}
        description={`Slug: ${detail.institution.slug}`}
      />
      <Card>
        <CardHeader>
          <CardTitle>{t("ui.metadata-instansi.ff12bddd")}</CardTitle>
          <CardDescription>{t("ui.informasi-non-sensitif-untuk-pen.7776783e")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p>
            {t("ui.status.f8c824ee")}
            <StatusBadge status={detail.institution.status} />
          </p>
          <p>
            {t("ui.id-instansi.d35c4f39")}
            {detail.institution.id}
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("ui.logo-instansi.7cd91d9f")}</CardTitle>
          <CardDescription>{t("ui.logo-akan-tampil-pada-sidebar-se.c0a1781f")}</CardDescription>
        </CardHeader>
        <CardContent>
          <InstitutionLogoForm
            institutionId={detail.institution.id}
            institutionName={detail.institution.name}
            logoUrl={detail.institution.logoUrl}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("ui.admin-instansi.fd940694")}</CardTitle>
          <CardDescription>{t("ui.menonaktifkan-admin-tidak-mengha.1d62c8bc")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex justify-end">
            <InstitutionAdminForm
              institutionId={detail.institution.id}
              institutionName={detail.institution.name}
            />
          </div>
          <MemberTable institutionId={detail.institution.id} members={detail.members} />
          <NumberedPagination
            page={detail.membersPage.page}
            pageSize={detail.membersPage.pageSize}
            totalItems={detail.membersPage.totalItems}
            hrefForPage={(page) =>
              paginationHref(
                `/platform/institutions/${detail.institution.id}`,
                {},
                "membersPage",
                page,
              )
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}
