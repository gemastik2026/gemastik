import type { AgentDraft, AgentVersionSnapshotV4 } from "./types";
import { agentDraftSchema } from "./schema";
import { normalizeAgentDraft, sortSnapshotData } from "./version-schema";

export function buildAgentSnapshot(input: AgentDraft): Readonly<AgentVersionSnapshotV4> {
  const draft = agentDraftSchema.parse(input);
  const normalized = normalizeAgentDraft(draft);
  return Object.freeze(sortSnapshotData(normalized));
}
