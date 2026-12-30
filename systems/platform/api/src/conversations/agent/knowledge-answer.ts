import type { Citation } from "../contracts";

export type KnowledgeClaim = {
  id: string;
  text: string;
  evidenceIds: string[];
  citations: Citation[];
};

export type KnowledgeSection = {
  id: string;
  heading: string;
  claims: KnowledgeClaim[];
};

export type KnowledgeToolResult = {
  status: "answered" | "partial" | "no_evidence" | "unavailable" | "forbidden" | "budget_exhausted";
  sections: KnowledgeSection[];
  unanswered: string[];
  message?: string | undefined;
};

export type KnowledgeAnswer = {
  text: string;
  citations: Citation[];
};

const NO_EVIDENCE_TEXT =
  "Sumber terbit yang tersedia belum menjawab pertanyaan itu. Saya tidak menemukan bukti resmi yang cocok.";

const UUID_PATTERN =
  /\[{0,2}\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*\]{0,2}/gi;

export function stripPublicUuids(value: string): string {
  return value.replace(UUID_PATTERN, "");
}

function claimsOf(results: KnowledgeToolResult[]): Map<string, KnowledgeClaim> {
  const claims = new Map<string, KnowledgeClaim>();
  for (const result of results) {
    for (const section of result.sections) {
      for (const claim of section.claims) {
        claims.set(claim.id, claim);
      }
    }
  }
  return claims;
}

export function hasValidKnowledgeMarker(
  modelText: string,
  results: KnowledgeToolResult[],
): boolean {
  const claims = claimsOf(results);
  const markerPattern = /\[\[((?:[^\]]|\](?!\]))+)\]\]/g;
  for (const match of modelText.matchAll(markerPattern)) {
    const inner = match[1] ?? "";
    const ids = [...inner.matchAll(/k[0-9]+(?:\.[0-9]+)+/gi)].map((entry) =>
      entry[0].toUpperCase(),
    );
    const residue = inner.replace(/k[0-9]+(?:\.[0-9]+)+/gi, "").replace(/[\s,[\]/;]+/g, "");
    if (ids.length > 0 && residue.length === 0 && ids.every((id) => claims.has(id))) {
      return true;
    }
  }
  return false;
}

export function assembleKnowledgeAnswer(
  modelText: string,
  results: KnowledgeToolResult[],
): KnowledgeAnswer {
  const claims = new Map<string, KnowledgeClaim>();
  const sectionClaims: Array<{ heading: string; claims: KnowledgeClaim[] }> = [];
  const limitations: string[] = [];
  for (const result of results) {
    if (result.message && result.sections.length === 0) limitations.push(result.message);
    for (const section of result.sections) {
      const sectionList: KnowledgeClaim[] = [];
      for (const claim of section.claims) {
        claims.set(claim.id, claim);
        sectionList.push(claim);
      }
      if (sectionList.length > 0) {
        sectionClaims.push({ heading: section.heading, claims: sectionList });
      }
    }
    limitations.push(...result.unanswered);
  }
  const numbering = new Map<string, { citation: Citation; referenceId: string }>();
  const used = new Set<string>();
  const marker = (claim: KnowledgeClaim): string => {
    const numbers: string[] = [];
    for (const citation of claim.citations) {
      const key = `${citation.sourceId}:${String(citation.location["revisionId"] ?? "")}:${String(
        citation.location["documentKey"] ?? "",
      )}`;
      let entry = numbering.get(key);
      if (!entry) {
        const referenceId = String(numbering.size + 1);
        entry = { citation: { ...citation, referenceId }, referenceId };
        numbering.set(key, entry);
      }
      numbers.push(entry.referenceId);
    }
    return [...new Set(numbers)].map((number) => `[${number}]`).join("");
  };
  const resultCitations = (): Citation[] => [...numbering.values()].map((entry) => entry.citation);

  const markerPattern = /\[\[((?:[^\]]|\](?!\]))+)\]\]/g;
  const matchedMarker = { value: false };
  const replaced = modelText.replace(markerPattern, (_whole, inner: string) => {
    const ids = [...inner.matchAll(/k[0-9]+(?:\.[0-9]+)+/gi)].map((match) =>
      match[0].toUpperCase(),
    );
    const residue = inner.replace(/k[0-9]+(?:\.[0-9]+)+/gi, "").replace(/[\s,[\]/;]+/g, "");
    if (ids.length === 0 || residue.length > 0) return "";
    const resolved = ids.map((id) => claims.get(id));
    if (resolved.some((claim) => !claim)) return "";
    matchedMarker.value = true;
    return "";
  });

  const uniqueLimitations = [...new Set(limitations)];
  if (matchedMarker.value) {
    const groups: Array<{ heading: string; claims: KnowledgeClaim[] }> = [];
    const groupByHeading = new Map<string, (typeof groups)[number]>();
    const seenClaims = new Set<string>();
    for (const section of sectionClaims) {
      let group = groupByHeading.get(section.heading);
      if (!group) {
        group = { heading: section.heading, claims: [] };
        groupByHeading.set(section.heading, group);
        groups.push(group);
      }
      for (const claim of section.claims) {
        if (seenClaims.has(claim.id)) continue;
        seenClaims.add(claim.id);
        group.claims.push(claim);
      }
    }
    const assembled = groups
      .filter((group) => group.claims.length > 0)
      .map((group) => {
        const body = group.claims
          .map((claim) => {
            used.add(claim.id);
            return `${claim.text} ${marker(claim)}`.trim();
          })
          .join(" ");
        return group.heading ? `**${group.heading}**\n${body}` : body;
      });
    if (uniqueLimitations.length > 0) {
      assembled.push(`Catatan keterbatasan: ${uniqueLimitations.join(" ")}`);
    }
    return {
      text: stripPublicUuids(assembled.join("\n\n").trim() || NO_EVIDENCE_TEXT),
      citations: resultCitations(),
    };
  }

  let replacedByText = replaced;
  for (const claim of claims.values()) {
    if (!claim.text || !replacedByText.includes(claim.text)) continue;
    used.add(claim.id);
    replacedByText = replacedByText.replace(claim.text, `${claim.text} ${marker(claim)}`.trim());
  }
  if (used.size > 0) {
    return {
      text: stripPublicUuids(
        [replacedByText.trim(), ...uniqueLimitations.map((item) => `Catatan: ${item}`)]
          .filter(Boolean)
          .join("\n\n"),
      ),
      citations: resultCitations(),
    };
  }

  if (sectionClaims.length === 0) {
    return {
      text: stripPublicUuids(modelText.trim() || uniqueLimitations[0] || NO_EVIDENCE_TEXT),
      citations: [],
    };
  }

  const assembled = sectionClaims.map((section) => {
    const body = section.claims
      .map((claim) => {
        used.add(claim.id);
        return `${claim.text} ${marker(claim)}`.trim();
      })
      .join(" ");
    return section.heading ? `**${section.heading}**\n${body}` : body;
  });
  if (uniqueLimitations.length > 0) {
    assembled.push(`Catatan keterbatasan: ${uniqueLimitations.join(" ")}`);
  }
  return { text: stripPublicUuids(assembled.join("\n\n")), citations: resultCitations() };
}

export class PublicTextFilter {
  private buffer = "";
  private emitted = "";

  push(delta: string): string {
    this.buffer += delta;
    const held = partialUuidSuffixLength(this.buffer);
    const cut = this.buffer.length - held;
    if (cut <= 0) return "";
    const ready = stripPublicUuids(this.buffer.slice(0, cut));
    this.buffer = this.buffer.slice(cut);
    this.emitted += ready;
    return ready;
  }

  flush(): string {
    const ready = stripPublicUuids(this.buffer);
    this.buffer = "";
    this.emitted += ready;
    return ready;
  }

  get text(): string {
    return this.emitted;
  }
}

function isHexText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const digit = code >= 48 && code <= 57;
    const lower = code >= 97 && code <= 102;
    const upper = code >= 65 && code <= 70;
    if (!digit && !lower && !upper) return false;
  }
  return true;
}

function isPartialUuidSuffix(value: string): boolean {
  let index = 0;
  let brackets = 0;
  while (index < value.length && value[index] === "[" && brackets < 2) {
    index += 1;
    brackets += 1;
  }
  while (index < value.length && /\s/.test(value[index] ?? "")) {
    index += 1;
  }
  const segments = value.slice(index).split("-");
  if (segments.length > 6) return false;
  const first = segments[0] ?? "";
  if (first.length > 8 || !isHexText(first)) return false;
  for (let segmentIndex = 1; segmentIndex < segments.length; segmentIndex += 1) {
    const segment = segments[segmentIndex] ?? "";
    const maxLength = segmentIndex === segments.length - 1 ? 12 : 4;
    if (segment.length > maxLength || !isHexText(segment)) return false;
  }
  return true;
}

function partialUuidSuffixLength(buffer: string): number {
  const max = Math.min(buffer.length, 44);
  for (let length = max; length > 0; length -= 1) {
    const suffix = buffer.slice(buffer.length - length);
    if (isPartialUuidSuffix(suffix)) {
      return length;
    }
  }
  return 0;
}
