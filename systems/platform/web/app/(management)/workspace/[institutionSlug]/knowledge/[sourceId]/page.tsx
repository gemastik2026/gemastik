import { KnowledgeSourceDetail } from "@/components/knowledge/knowledge-source-detail";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getKnowledgeSourceDetail } from "@/lib/knowledge/detail";
import {
  deleteSourceAction,
  getKnowledgeProcessingAction,
  getKnowledgeSourceDetailAction,
  saveKnowledgeSourceAction,
} from "../actions";

export default async function KnowledgeDetailPage({ params }: { params: Promise<{ institutionSlug: string; sourceId: string }> }) {
  const { institutionSlug, sourceId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const detail = await getKnowledgeSourceDetail({
    actorId: actor.id,
    institutionId: membership.institutionId,
    sourceId,
  });
  return <KnowledgeSourceDetail
    institutionSlug={institutionSlug}
    detail={detail}
    saveAction={saveKnowledgeSourceAction.bind(null, institutionSlug)}
    detailAction={getKnowledgeSourceDetailAction.bind(null, institutionSlug)}
    statusAction={getKnowledgeProcessingAction.bind(null, institutionSlug)}
    deleteAction={deleteSourceAction.bind(null, institutionSlug)}
  />;
}
