import type { AgentDraft, AgentVersionSnapshot } from "./types";
import { agentDraftSchema } from "./schema";

export function buildAgentSnapshot(input: AgentDraft): Readonly<AgentVersionSnapshot> {
  const draft = agentDraftSchema.parse(input);
  const snapshot: AgentVersionSnapshot = {
    schemaVersion: 1,
    model: "qwen3:14b",
    embeddingModel: "nomic-embed-text",
    id: draft.id,
    name: draft.name,
    description: draft.description,
    instructions: draft.instructions,
    fallbackMessage: draft.fallbackMessage,
    skills: draft.skills.toSorted((a, b) => a.sortOrder - b.sortOrder).map((skill) => ({
      ...skill,
      fields: skill.fields.toSorted((a, b) => a.sortOrder - b.sortOrder),
      knowledge: skill.knowledge.toSorted((a, b) => a.sourceId.localeCompare(b.sourceId)),
      tools: skill.tools.toSorted((a, b) => a.toolId.localeCompare(b.toolId)),
    })),
    agentKnowledge: draft.agentKnowledge.toSorted((a, b) => a.sourceId.localeCompare(b.sourceId)),
    scenarios: draft.scenarios.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
  return Object.freeze(snapshot);
}
