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
          <CardTitle>Metadata instansi</CardTitle>
          <CardDescription>Informasi non-sensitif untuk pengelolaan platform.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p>
            Status: <StatusBadge status={detail.institution.status} />
          </p>
          <p>ID instansi: {detail.institution.id}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Logo instansi</CardTitle>
          <CardDescription>
            Logo akan tampil pada sidebar seluruh workspace instansi ini.
          </CardDescription>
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
          <CardTitle>Admin instansi</CardTitle>
          <CardDescription>
            Menonaktifkan admin tidak menghapus akun atau data tenant.
          </CardDescription>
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
