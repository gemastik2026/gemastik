export type InformationPurposeClassification = {
  torRequired: boolean;
  categories: string[];
  matchedTerms: string[];
};

type PurposeRule = {
  category: string;
  terms: readonly string[];
};

/**
 * The MCP contract intentionally keeps ToR optional.  This policy adds the
 * purpose-dependent rule without changing that reusable contract or any
 * other service's document policy.
 */
const INFORMATION_PURPOSE_RULES: readonly PurposeRule[] = [
  { category: "pengkajian", terms: ["pengkajian", "kajian"] },
  { category: "analisis", terms: ["analisis", "analisa"] },
  {
    category: "pengawasan",
    terms: ["pengawasan", "supervisi", "monitoring", "pemantauan"],
  },
  { category: "kontrol sosial", terms: ["kontrol sosial", "pengawasan sosial"] },
  { category: "penelitian", terms: ["penelitian", "riset"] },
  {
    category: "pengumpulan data",
    terms: ["pengumpulan data", "pendataan", "survei", "survey", "sensus"],
  },
  { category: "pendampingan", terms: ["pendampingan", "asistensi", "advokasi"] },
  {
    category: "tugas akhir dan sejenisnya",
    terms: [
      "tugas akhir",
      "skripsi",
      "tesis",
      "disertasi",
      "proyek akhir",
      "project akhir",
      "karya akhir",
      "karya ilmiah",
      "desain teknik",
    ],
  },
];

const NEGATION_TERMS = new Set(["bukan", "tidak", "tanpa"]);
const CONTRAST_TERMS = new Set(["melainkan", "tetapi", "namun", "justru"]);

export const INFORMATION_REQUEST_TOR_NOTICE =
  "Catatan: TOR/Kerangka Acuan Kerja menjadi wajib jika tujuan penggunaan termasuk pengkajian, analisis, pengawasan, kontrol sosial, penelitian, pengumpulan data, pendampingan, tugas akhir, atau kegiatan sejenisnya (misalnya skripsi, tesis, disertasi, proyek akhir, atau desain teknik). Selain itu, TOR bersifat opsional.";

export const INFORMATION_REQUEST_TOR_REQUIRED_MESSAGE =
  "ToR wajib dilampirkan karena tujuan penggunaan termasuk pengkajian, analisis, pengawasan, kontrol sosial, penelitian, pengumpulan data, pendampingan, tugas akhir, atau kegiatan sejenisnya. Unggah ToR lalu panggil ulang validasi.";

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("id-ID")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function tokenSequences(value: string): string[] {
  return normalize(value).split(/\s+/).filter(Boolean);
}

function containsUnnegatedTerm(tokens: string[], term: string): boolean {
  const termTokens = tokenSequences(term);
  if (termTokens.length === 0 || termTokens.length > tokens.length) return false;

  for (let index = 0; index <= tokens.length - termTokens.length; index += 1) {
    if (!termTokens.every((token, offset) => tokens[index + offset] === token)) continue;
    const preceding = tokens.slice(Math.max(0, index - 4), index);
    const lastContrast = preceding.reduce(
      (last, token, precedingIndex) => CONTRAST_TERMS.has(token) ? precedingIndex : last,
      -1,
    );
    if (!preceding.slice(lastContrast + 1).some((token) => NEGATION_TERMS.has(token))) return true;
  }
  return false;
}

export function classifyInformationPurpose(value: unknown): InformationPurposeClassification {
  if (typeof value !== "string" || value.trim().length === 0) {
    return { torRequired: false, categories: [], matchedTerms: [] };
  }

  const purposeTokens = tokenSequences(value);
  const categories: string[] = [];
  const matchedTerms: string[] = [];

  for (const rule of INFORMATION_PURPOSE_RULES) {
    const matches = rule.terms.filter((term) => containsUnnegatedTerm(purposeTokens, term));
    if (matches.length === 0) continue;
    categories.push(rule.category);
    matchedTerms.push(...matches);
  }

  return {
    torRequired: matchedTerms.length > 0,
    categories,
    matchedTerms: [...new Set(matchedTerms)],
  };
}

function operationLeaf(operation: string): string {
  return operation.slice(operation.lastIndexOf("/") + 1).toLocaleLowerCase("id-ID");
}

export function isInformationRequestOperation(operation: string): boolean {
  return operationLeaf(operation) === "ppid.create_information_request";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function purposeFromArguments(args: Record<string, unknown>): unknown {
  if (typeof args.tujuan_penggunaan === "string") return args.tujuan_penggunaan;

  for (const nestedKey of ["payload", "draft"]) {
    const nested = asRecord(args[nestedKey]);
    if (nested && typeof nested.tujuan_penggunaan === "string") {
      return nested.tujuan_penggunaan;
    }
  }
  return undefined;
}

export function informationRequestTorRequired(args: Record<string, unknown>): boolean {
  return classifyInformationPurpose(purposeFromArguments(args)).torRequired;
}

export function effectiveInformationRequestDocumentRequired(input: {
  operation: string;
  fieldKey: string;
  staticRequired: boolean;
  arguments: Record<string, unknown>;
}): boolean {
  return input.staticRequired
    || (
      isInformationRequestOperation(input.operation)
      && input.fieldKey === "tor"
      && informationRequestTorRequired(input.arguments)
    );
}

export function missingInformationRequestTor(input: {
  operation: string;
  arguments: Record<string, unknown>;
  preparedFieldKeys: Iterable<string>;
}): string | null {
  if (!isInformationRequestOperation(input.operation)) return null;
  if (!informationRequestTorRequired(input.arguments)) return null;
  if ([...input.preparedFieldKeys].some((fieldKey) => fieldKey === "tor")) return null;
  return INFORMATION_REQUEST_TOR_REQUIRED_MESSAGE;
}

export function informationRequestConditionalInstructions(operation: string): string | null {
  if (!isInformationRequestOperation(operation)) return null;
  return [
    "Aturan khusus permohonan informasi publik: ToR bersifat kondisional.",
    "Setelah tujuan penggunaan warga diketahui, ToR harus diperlakukan sebagai dokumen yang wajib bila tujuan itu memuat pengkajian/kajian, analisis/analisa, pengawasan, kontrol sosial, penelitian/riset, pengumpulan data/pendataan, pendampingan, atau tugas akhir dan sejenisnya seperti skripsi, tesis, disertasi, proyek akhir, karya ilmiah, atau desain teknik.",
    "Untuk tujuan lain, ToR tetap opsional. Ikuti hasil validator dan gerbang platform; jangan mengklaim ToR opsional ketika tujuan warga memicu aturan kondisional.",
  ].join(" ");
}
