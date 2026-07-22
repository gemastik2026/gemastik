import type { AgentDraft, AgentVersionSnapshotV2 } from "./types";
import { agentDraftSchema } from "./schema";
import { normalizeAgentDraft, sortSnapshotData } from "./version-schema";

export function buildAgentSnapshot(input: AgentDraft): Readonly<AgentVersionSnapshotV2> {
  const draft = agentDraftSchema.parse(input);
  const normalized = normalizeAgentDraft(draft);
  return Object.freeze(sortSnapshotData(normalized));
}
