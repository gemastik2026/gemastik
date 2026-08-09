import type { LiveGovAgent } from "./live-agent";
import { resolveSkillForOperation } from "./operation-skill-resolver";

type NumberedEntry = { number: number; value: string };

export type OrderedMutationArguments = {
  operation: string;
  arguments: Record<string, string>;
};

function parseNumberedEntries(text: string): NumberedEntry[] {
  const marker = /(?:^|\s)(\d{1,3})[.)]\s*/g;
  const matches = [...text.matchAll(marker)];
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length
      ? (matches[index + 1]?.index ?? text.length)
      : text.length;
    return {
      number: Number(match[1]),
      value: text.slice(start, end).replace(/\s+/g, " ").trim(),
    };
  });
}

export function looksLikeOrderedFieldInput(text: string): boolean {
  const entries = parseNumberedEntries(text);
  return entries.length >= 2
    && entries[0]?.number === 1
    && entries.every((entry, index) => entry.number === index + 1);
}

/**
 * Converts an unambiguous 1..N citizen response into the published mutation
 * field order. Values remain raw here; gatekeeper validation performs the
 * service-specific canonicalization and validation afterward.
 */
export function extractOrderedMutationArguments(
  live: LiveGovAgent,
  text: string,
): OrderedMutationArguments | null {
  const entries = parseNumberedEntries(text);
  if (entries.length === 0 || !entries.every((entry, index) => entry.number === index + 1)) {
    return null;
  }

  const candidates = live.tools
    .filter((tool) => tool.available && tool.mutation)
    .flatMap((tool) => {
      const skill = resolveSkillForOperation(live, tool.runtimeName);
      return skill && skill.fields.length === entries.length
        ? [{ operation: tool.runtimeName, skill }]
        : [];
    });
  const uniqueCandidates = [...new Map(candidates.map((candidate) => [candidate.operation, candidate])).values()];
  if (uniqueCandidates.length !== 1) return null;

  const candidate = uniqueCandidates[0]!;
  const fields = [...candidate.skill.fields].sort((left, right) => left.sortOrder - right.sortOrder);
  return {
    operation: candidate.operation,
    arguments: Object.fromEntries(fields.map((field, index) => [field.fieldKey, entries[index]!.value])),
  };
}
