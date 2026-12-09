import { PageHeader } from "@/components/admin/page-header";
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
  const view = await getWorkspaceOverview({
    institutionId: membership.institutionId,
    institutionName: membership.institutionName,
    institutionSlug,
  });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Ringkasan workspace"
        description="Prasyarat nyata, status operasi, dan tindakan berikutnya untuk pengelolaan Skills."
      />
      <WorkspaceOverview view={view} />
    </div>
  );
}
