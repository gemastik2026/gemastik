import { PageHeader } from "@/components/admin/page-header";
import { BatchDetail } from "@/components/knowledge/batch-detail";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getKnowledgeBatchDetail } from "@/lib/knowledge/batches";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";

export default async function KnowledgeBatchDetailPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; batchId: string }>;
}) {
  const { institutionSlug, batchId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext({ actor, membership }, institutionSlug);
  const detail = await getKnowledgeBatchDetail({ context, batchId });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Detail unggahan" description="Status pemrosesan batch unggahan." />
      <BatchDetail detail={detail} />
    </div>
  );
}
