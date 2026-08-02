import "server-only";

export type ReviewDecision = "approve" | "reject";
export type ReviewNextState = "indexing" | "rejected";

export const ADMIN_FAILED_REVIEW = "ADMIN_FAILED_REVIEW";

/** Map an approve/reject decision onto the result state transition the review
 * RPC applies. Approve only moves `needs_review` to `indexing`; reject moves it
 * to the terminal `rejected` state. There is no Keep path: approved content is
 * indexed into an isolated workspace and never activates serving content. */
export function toReviewNextState(decision: ReviewDecision): ReviewNextState {
  return decision === "approve" ? "indexing" : "rejected";
}
