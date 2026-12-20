import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { KnowledgeItemDetail } from "@/components/knowledge/knowledge-item-detail";
import { createPlatformKnowledgeRouteContext } from "@/components/knowledge/knowledge-route-context";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeItemDetail, KnowledgeSourceNotFoundError } from "@/lib/knowledge/service";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PlatformKnowledgeDetailPage({
  params,
}: {
  params: Promise<{ sourceId: string }>;
}) {
  const { sourceId } = await params;
  if (!UUID_PATTERN.test(sourceId)) notFound();
  const context = createPlatformKnowledgeContext(await requirePlatformAdmin());
  let item: Awaited<ReturnType<typeof getKnowledgeItemDetail>>;
  try {
    item = await getKnowledgeItemDetail(context, sourceId);
  } catch (error) {
    if (error instanceof KnowledgeSourceNotFoundError) notFound();
    throw error;
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={item.title}
        description="Status publikasi Knowledge dan riwayat indeksnya."
      />
      <KnowledgeItemDetail routeContext={createPlatformKnowledgeRouteContext()} item={item} />
    </div>
  );
}
