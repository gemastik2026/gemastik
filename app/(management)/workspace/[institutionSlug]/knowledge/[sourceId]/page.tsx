import { PageHeader } from "@/components/admin/page-header";
import { SourceDetail } from "@/components/knowledge/source-detail";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getKnowledgeSourceDetail } from "@/lib/knowledge/service";
import { deleteSourceAction, reindexSourceAction, replaceFileSourceAction } from "../actions";

export default async function KnowledgeDetailPage({ params }: { params: Promise<{ institutionSlug: string; sourceId: string }> }) {
  const { institutionSlug, sourceId } = await params;
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const source = await getKnowledgeSourceDetail(membership.institutionId, sourceId);
  return <div className="flex flex-col gap-6"><PageHeader title={source.title} description="Metadata sumber dan status pemrosesan. Isi file maupun vektor tidak ditampilkan." />
    <SourceDetail source={source} onReindex={reindexSourceAction.bind(null, institutionSlug, sourceId)} onReplace={replaceFileSourceAction.bind(null, institutionSlug, sourceId)} onDelete={deleteSourceAction.bind(null, institutionSlug, sourceId)} />
  </div>;
}
