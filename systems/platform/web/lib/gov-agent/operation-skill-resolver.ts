import type { LiveGovAgent } from "./live-agent";

type LiveSkill = LiveGovAgent["skills"][number];

function schemaProperties(tool: LiveGovAgent["tools"][number]): string[] {
  const inputSchema = tool.inputSchema;
  if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema)) return [];
  const properties = (inputSchema as { properties?: unknown }).properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return [];
  return Object.keys(properties);
}

/** Resolves one available mutation operation to its strongest matching Skill. */
export function resolveSkillForOperation(
  live: LiveGovAgent,
  operation: string,
): LiveSkill | null {
  const tool = live.tools.find(
    (candidate) =>
      candidate.available && candidate.mutation && candidate.runtimeName === operation,
  );
  if (!tool) return null;

  const propertyKeys = new Set(schemaProperties(tool));
  let bestSkill: LiveSkill | null = null;
  let bestOverlap = 0;
  for (const skill of live.skills) {
    const fieldKeys = new Set(skill.fields.map((field) => field.fieldKey));
    let overlap = 0;
    for (const propertyKey of propertyKeys) {
      if (fieldKeys.has(propertyKey)) overlap += 1;
    }
    if (overlap > bestOverlap) {
      bestSkill = skill;
      bestOverlap = overlap;
    }
  }
  return bestSkill;
}
