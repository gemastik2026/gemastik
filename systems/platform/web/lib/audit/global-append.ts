import "server-only";

/** @deprecated Use appendAuditEvent; the owner-aware append path is shared by
 * platform and institution resources. Kept as a thin export while callers
 * migrate in later domain tasks. */
export { appendAuditEvent as appendGlobalKnowledgeAuditEvent } from "./service";
