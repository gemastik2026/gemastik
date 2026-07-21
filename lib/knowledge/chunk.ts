import { createHash } from "node:crypto";
import type { KnowledgeSection } from "./extract";

const TARGET_TOKENS = 700; const MAX_TOKENS = 800; const OVERLAP_TOKENS = 100;
const targetChars = TARGET_TOKENS * 4; const maxChars = MAX_TOKENS * 4; const overlapChars = OVERLAP_TOKENS * 4;
export type KnowledgeChunk = { chunkIndex: number; content: string; overlapTail: string; estimatedTokens: number; checksum: string; location: Record<string, unknown> };
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
const tokens = (value: string) => Math.ceil(value.length / 4);

function takeFragment(remaining: string, limit: number): [string, string] {
  if (remaining.length <= limit) return [normalize(remaining), ""];
  const paragraph = remaining.lastIndexOf("\n\n", limit);
  const sentence = Math.max(remaining.lastIndexOf(". ", limit), remaining.lastIndexOf("! ", limit), remaining.lastIndexOf("? ", limit));
  const word = remaining.lastIndexOf(" ", limit);
  const cut = paragraph > 0 ? paragraph : sentence > 0 ? sentence + 1 : word > 0 ? word : limit;
  return [normalize(remaining.slice(0, cut)), remaining.slice(cut).trim()];
}
function tail(value: string) { return value.slice(Math.max(0, value.length - overlapChars)).trim(); }

export function chunkDocument(input: { title: string; sections: KnowledgeSection[] }): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = []; const checksums = new Set<string>();
  for (const section of input.sections) {
    const location = { title: input.title, ...(section.page ? { page: section.page } : {}), ...(section.heading ? { heading: section.heading } : {}), ...(section.reference ? { reference: section.reference } : {}) };
    let remaining = section.text.trim();
    let overlap = "";
    while (remaining) {
      const maxNewChars = maxChars - (overlap ? overlap.length + 1 : 0);
      const [fragment, rest] = takeFragment(remaining, Math.min(targetChars, maxNewChars));
      remaining = rest;
      if (!fragment) continue;
      const content = overlap ? `${overlap}\n${fragment}` : fragment;
      if (tokens(content) > MAX_TOKENS) throw new Error("Chunk token limit invariant violated.");
      const checksum = createHash("sha256").update(`${normalize(content)}\n${JSON.stringify(location)}`).digest("hex");
      if (checksums.has(checksum)) continue;
      checksums.add(checksum);
      overlap = tail(content);
      chunks.push({ chunkIndex: chunks.length, content, overlapTail: overlap, estimatedTokens: tokens(content), checksum, location });
    }
  }
  return chunks;
}
