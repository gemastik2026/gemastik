import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { RetryAction } from "@/components/admin/retry-action";
import { WorkspaceOverview } from "@/components/admin/workspace-overview";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getWorkspaceOverview } from "@/lib/workspace/overview";

export default async function WorkspaceSummaryPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  let view: Awaited<ReturnType<typeof getWorkspaceOverview>>;
  try {
    view = await getWorkspaceOverview({
      institutionId: membership.institutionId,
      institutionName: membership.institutionName,
      institutionSlug,
    });
  } catch {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Beranda"
          description={`Ringkasan Integrasi MCP dan Basis Pengetahuan ${membership.institutionName}.`}
        />
        <PageState
          kind="error"
          title="Ringkasan workspace gagal dimuat"
          description="Data instansi tidak dapat diambil saat ini. Tidak ada perubahan yang dilakukan. Coba muat ulang."
          action={<RetryAction />}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Beranda"
        description={`Ringkasan Integrasi MCP dan Basis Pengetahuan ${membership.institutionName}.`}
      />
      <WorkspaceOverview view={view} />
    </div>
  );
}
