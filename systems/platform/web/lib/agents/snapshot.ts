import type { AgentDraft, AgentVersionSnapshotV5 } from "./types";
import { agentDraftSchema } from "./schema";
import { normalizeAgentDraft, normalizeAgentVersionSnapshot, sortSnapshotData } from "./version-schema";

export function buildAgentSnapshot(input: AgentDraft): Readonly<AgentVersionSnapshotV5> {
  const draft = agentDraftSchema.parse(input);
  const normalized = normalizeAgentDraft(draft);
  const v4 = sortSnapshotData(normalized);
  return Object.freeze(normalizeAgentVersionSnapshot(v4));
}
