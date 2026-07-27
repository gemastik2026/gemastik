import { requireInstitutionAdmin } from "@/lib/auth/access";
import { getKnowledgeReviewDetail } from "@/lib/knowledge/review";
import { ReviewWorkspace } from "@/components/knowledge/review-workspace";
import {
  saveDraftAction, resetDraftAction, rejectDraftAction, approveDraftAction, reparseSourceAction,
} from "../../actions";

export default async function ReviewPage({ params }: { params: Promise<{ institutionSlug: string; sourceId: string }> }) {
  const { institutionSlug, sourceId } = await params;
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const detail = await getKnowledgeReviewDetail({ actorId: actor.id, institutionId: membership.institutionId, sourceId });
  const contentChecksum = detail.sourceChecksum;

  return <ReviewWorkspace
    detail={detail}
    onSave={async (input) => saveDraftAction(institutionSlug, { sourceId, ...input })}
    onReset={async (input) => resetDraftAction(institutionSlug, { sourceId, ...input })}
    onReject={async (input) => rejectDraftAction(institutionSlug, { sourceId, ...input })}
    onApprove={async (input) => approveDraftAction(institutionSlug, { sourceId, ...input })}
    onReparse={async () => {
      if (!contentChecksum) throw new Error("Checksum konten tidak tersedia.");
      await reparseSourceAction(institutionSlug, { sourceId, contentChecksum });
    }}
  />;
}
