import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeReviewDetail } from "@/lib/knowledge/review";
import { ReviewWorkspace } from "@/components/knowledge/review-workspace";
import {
  approveReviewDraftAction,
  rejectReviewDraftAction,
  reparseReviewSourceAction,
  resetReviewDraftAction,
  saveReviewDraftAction,
} from "../../actions";

export default async function ReviewPage({
  params,
}: {
  params: Promise<{ institutionSlug: string; sourceId: string }>;
}) {
  const { institutionSlug, sourceId } = await params;
  const context = createWorkspaceKnowledgeContext(
    await requireInstitutionAdmin(institutionSlug),
    institutionSlug,
  );
  const detail = await getKnowledgeReviewDetail({ context, sourceId });

  return (
    <ReviewWorkspace
      detail={detail}
      backHref={`/workspace/${institutionSlug}/knowledge/${sourceId}`}
      onSave={saveReviewDraftAction.bind(null, institutionSlug, sourceId)}
      onReset={resetReviewDraftAction.bind(null, institutionSlug, sourceId)}
      onReject={rejectReviewDraftAction.bind(null, institutionSlug, sourceId)}
      onApprove={approveReviewDraftAction.bind(null, institutionSlug, sourceId)}
      onReparse={reparseReviewSourceAction.bind(
        null,
        institutionSlug,
        sourceId,
        detail.sourceChecksum,
      )}
    />
  );
}
