import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { getKnowledgeReviewDetail } from "@/lib/knowledge/review";
import { ReviewWorkspace } from "@/components/knowledge/review-workspace";
import {
  approveReviewDraftAction,
  rejectReviewDraftAction,
  reparseReviewSourceAction,
  resetReviewDraftAction,
  saveReviewDraftAction,
} from "../../actions";

export default async function PlatformKnowledgeReviewPage({
  params,
}: {
  params: Promise<{ sourceId: string }>;
}) {
  const { sourceId } = await params;
  const context = createPlatformKnowledgeContext(await requirePlatformAdmin());
  const detail = await getKnowledgeReviewDetail({ context, sourceId });
  return (
    <ReviewWorkspace
      detail={detail}
      onSave={saveReviewDraftAction.bind(null, sourceId)}
      onReset={resetReviewDraftAction.bind(null, sourceId)}
      onReject={rejectReviewDraftAction.bind(null, sourceId)}
      onApprove={approveReviewDraftAction.bind(null, sourceId)}
      onReparse={reparseReviewSourceAction.bind(null, sourceId, detail.sourceChecksum)}
    />
  );
}
