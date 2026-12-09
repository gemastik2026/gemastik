import type {
  ScrapeJobAction,
  ScrapeJobOperation,
  ScrapeJobState,
  ScrapeResultKind,
  ScrapeResultState,
  ScrapeResultSummary,
} from "./job-types";

export const JOB_TRANSITIONS: Record<ScrapeJobState, readonly ScrapeJobState[]> = {
  queued: ["scraping", "cancelled"],
  scraping: ["needs_review", "failed", "cancelled", "purging"],
  needs_review: ["indexing", "failed"],
  failed: ["retrying"],
  cancelled: ["retrying"],
  retrying: ["scraping", "cancelled"],
  indexing: ["needs_review", "failed", "purging"],
  purging: ["completed"],
  completed: [],
};

export const RESULT_TRANSITIONS: Record<ScrapeResultState, readonly ScrapeResultState[]> = {
  discovered: ["processing"],
  processing: ["needs_review", "failed"],
  needs_review: ["indexing", "rejected", "failed"],
  failed: ["retrying"],
  retrying: ["processing", "failed"],
  indexing: ["indexed", "failed"],
  indexed: [],
  rejected: [],
};

/**
 * Aggregates result states into a job state. Reviewable content wins over
 * indexing; an all-rejected Scrape/Crawl job is "failed".
 *
 * The result set carries no operation or acquisition-complete flag, so an
 * empty set (returned as "queued") must not be used to infer purge eligibility
 * or a completed empty Map. Callers gate on the stored job state and the
 * explicit `acquisitionComplete` flag required by `derivePurgeEligibility`.
 */
export function deriveJobState(
  results: ReadonlyArray<{ kind: ScrapeResultKind; state: ScrapeResultState }>,
): ScrapeJobState {
  const content = results.filter((result) => result.kind === "content");
  if (content.some((result) => result.state === "needs_review")) return "needs_review";
  if (results.some((result) => result.kind === "discovery")) return "purging";
  if (content.length > 0 && content.every((result) => result.state === "rejected")) return "failed";
  if (content.some((result) => result.state === "indexed")) return "purging";
  if (content.length > 0 && content.every((result) => result.state === "failed")) return "failed";
  return "queued";
}

export function derivePurgeEligibility(input: {
  operation: ScrapeJobOperation;
  acquisitionComplete: boolean;
  resultStates: ScrapeResultState[];
}): { eligible: boolean; reason: string | null } {
  if (!input.acquisitionComplete) {
    return { eligible: false, reason: "Acquisition is not complete." };
  }
  if (input.operation === "map") {
    if (input.resultStates.every((state) => state === "discovered")) {
      return { eligible: true, reason: null };
    }
    return { eligible: false, reason: "Map results are not durably persisted." };
  }
  if (!input.resultStates.includes("indexed")) {
    return { eligible: false, reason: "No content result has been indexed." };
  }
  if (input.resultStates.some((state) => state !== "indexed" && state !== "rejected")) {
    return { eligible: false, reason: "Content results are not terminal." };
  }
  return { eligible: true, reason: null };
}

const CANCEL: ScrapeJobAction[] = ["cancel"];
const REVIEW_OR_FAIL: ScrapeJobAction[] = ["review", "fail"];
const RETRY_OR_DELETE: ScrapeJobAction[] = ["retry", "delete"];
const NONE: ScrapeJobAction[] = [];
const OPEN_KNOWLEDGE_ITEMS: ScrapeJobAction[] = ["open_knowledge_items"];

for (const actions of [CANCEL, REVIEW_OR_FAIL, RETRY_OR_DELETE, NONE, OPEN_KNOWLEDGE_ITEMS]) {
  Object.freeze(actions);
}

export function allowedActionsForJob(state: ScrapeJobState): ScrapeJobAction[] {
  switch (state) {
    case "queued":
    case "scraping":
    case "retrying":
      return CANCEL;
    case "needs_review":
      return REVIEW_OR_FAIL;
    case "failed":
    case "cancelled":
      return RETRY_OR_DELETE;
    case "indexing":
    case "purging":
      return NONE;
    case "completed":
      return OPEN_KNOWLEDGE_ITEMS;
  }
}

export function selectRetryTargets(results: ScrapeResultSummary[]): ScrapeResultSummary[] {
  return results.filter(
    (result) =>
      (result.kind === "content" && result.state === "failed") ||
      (result.kind === "discovery" && result.state === "discovered"),
  );
}
