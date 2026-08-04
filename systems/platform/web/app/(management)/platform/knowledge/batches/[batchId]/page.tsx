import { PageHeader } from "@/components/admin/page-header";
import { BatchDetail } from "@/components/knowledge/batch-detail";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeBatchDetail } from "@/lib/knowledge/batches";

export default async function PlatformKnowledgeBatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  const detail = await getKnowledgeBatchDetail({ context: createPlatformKnowledgeContext(await requirePlatformAdmin()), batchId });
  return <div className="flex flex-col gap-6"><PageHeader title="Detail unggahan" description="Status pemrosesan batch unggahan." /><BatchDetail detail={detail} /></div>;
}
