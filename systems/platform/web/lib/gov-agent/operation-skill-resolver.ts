import type { LiveGovAgent } from "./live-agent";

type LiveSkill = LiveGovAgent["skills"][number];

function operationAliases(value: string): Set<string> {
  const aliases = new Set([value]);
  const separator = value.lastIndexOf("/");
  if (separator >= 0 && separator < value.length - 1) {
    aliases.add(value.slice(separator + 1));
  }
  return aliases;
}

function bindingMatches(
  binding: string | undefined,
  operation: string,
  tool: LiveGovAgent["tools"][number],
): boolean {
  if (!binding) return false;
  const operationNames = new Set([
    ...operationAliases(operation),
    ...operationAliases(tool.name),
    ...operationAliases(tool.runtimeName),
  ]);
  return operationNames.has(binding);
}

/** Resolves one available mutation operation only through explicit Skill metadata. */
export function resolveSkillForOperation(live: LiveGovAgent, operation: string): LiveSkill | null {
  const tool = live.tools.find(
    (candidate) =>
      candidate.available &&
      candidate.mutation &&
      operationAliases(candidate.runtimeName).has(operation),
  );
  if (!tool) return null;

  return (
    live.skills.find((skill) =>
      bindingMatches(skill.runtimeMetadata?.submissionTool, operation, tool),
    ) ?? null
  );
}
