import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { KnowledgeItemCollection } from "@/components/knowledge/knowledge-item-collection";
import { KnowledgeIntakeQueue } from "@/components/knowledge/knowledge-intake-queue";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeIntakeQueue } from "@/lib/knowledge/service";
import { getKnowledgeItems } from "@/lib/knowledge/queries";

export default async function PlatformKnowledgePage() {
  const actor = await requirePlatformAdmin();
  const context = createPlatformKnowledgeContext(actor);
  const [intake, items] = await Promise.all([
    getKnowledgeIntakeQueue(context),
    getKnowledgeItems({ spaceId: "global", status: null, cursor: null }),
  ]);
  return <div className="flex flex-col gap-6">
    <PageHeader title="Knowledge Global" description="Satu koleksi global untuk semua Agent dan instansi." />
    <KnowledgeIntakeQueue routeContext={{ portal: "platform", basePath: "/platform/knowledge", apiBasePath: "/api/platform/knowledge" }} items={intake} />
    {items.items.length ? <KnowledgeItemCollection routeContext={{ portal: "platform", basePath: "/platform/knowledge", apiBasePath: "/api/platform/knowledge" }} items={items.items} /> : <PageState kind="empty" title="Belum ada Knowledge Items" description="Koleksi global masih kosong." />}
  </div>;
}
