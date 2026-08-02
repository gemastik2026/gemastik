import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { getKnowledgeReviewDetail } from "@/lib/knowledge/review";
import { ReviewWorkspace } from "@/components/knowledge/review-workspace";
import { approveDraftAction, rejectDraftAction, reparseSourceAction, resetDraftAction, saveDraftAction } from "../../actions";

export default async function PlatformKnowledgeReviewPage({ params }: { params: Promise<{ sourceId: string }> }) {
  const { sourceId } = await params;
  const context = createPlatformKnowledgeContext(await requirePlatformAdmin());
  const detail = await getKnowledgeReviewDetail({ context, sourceId });
  return <ReviewWorkspace
    detail={detail}
    onSave={(input) => saveDraftAction({ sourceId, ...input })}
    onReset={(input) => resetDraftAction({ sourceId, ...input })}
    onReject={(input) => rejectDraftAction({ sourceId, ...input })}
    onApprove={(input) => approveDraftAction({ sourceId, ...input })}
    onReparse={async () => {
      if (!detail.sourceChecksum) throw new Error("Checksum konten tidak tersedia.");
      await reparseSourceAction({ sourceId, contentChecksum: detail.sourceChecksum });
    }}
  />;
}
