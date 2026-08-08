import type { ParseJobMetadata } from "@/lib/lightrag/contracts";

export function createKnowledgeParseMetadata(
  input: Omit<ParseJobMetadata, "parseProfile">,
): ParseJobMetadata {
  return {
    ...input,
    parseProfile: "knowledge",
  };
}
