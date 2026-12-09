import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { KnowledgeItemDetail } from "@/components/knowledge/knowledge-item-detail";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeItemDetail } from "@/lib/knowledge/service";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function KnowledgeDetailPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; sourceId: string }>;
}) {
  const { institutionSlug, sourceId } = await params;
  if (!UUID_PATTERN.test(sourceId)) notFound();
  const authorized = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext(authorized, institutionSlug);
  let item;
  try {
    item = await getKnowledgeItemDetail(context, sourceId);
  } catch {
    notFound();
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={item.title}
        description="Status publikasi Knowledge dan riwayat indeksnya."
      />
      <KnowledgeItemDetail institutionSlug={institutionSlug} item={item} />
    </div>
  );
}
