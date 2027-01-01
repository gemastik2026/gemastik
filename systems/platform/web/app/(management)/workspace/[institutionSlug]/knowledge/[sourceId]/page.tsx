import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/admin/page-header";
import { buttonVariants } from "@/components/ui/button-variants";
import { KnowledgeItemDetail } from "@/components/knowledge/knowledge-item-detail";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeItemDetail, KnowledgeSourceNotFoundError } from "@/lib/knowledge/service";
import { t } from "@/lib/i18n";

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
        description="Detail Basis Pengetahuan: status publikasi, tinjauan, dan riwayat indeksnya."
        action={
          <Link
            className={buttonVariants({ variant: "outline" })}
            href={`/workspace/${institutionSlug}/knowledge`}
          >
            {t("ui.kembali-ke-basis-pengetahuan.9c93a9db")}
          </Link>
        }
      />
      <KnowledgeItemDetail institutionSlug={institutionSlug} item={item} />
    </div>
  );
}
