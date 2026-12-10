const PURPOSE_RULES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["pengkajian", ["pengkajian", "kajian"]],
  ["analisis", ["analisis", "analisa"]],
  ["pengawasan", ["pengawasan", "supervisi", "monitoring", "pemantauan"]],
  ["kontrol sosial", ["kontrol sosial", "pengawasan sosial"]],
  ["penelitian", ["penelitian", "riset"]],
  ["pengumpulan data", ["pengumpulan data", "pendataan", "survei", "survey", "sensus"]],
  ["pendampingan", ["pendampingan", "asistensi", "advokasi"]],
  [
    "tugas akhir dan sejenisnya",
    [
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
  ],
];

const NEGATION_TERMS = new Set(["bukan", "tidak", "tanpa"]);
const CONTRAST_TERMS = new Set(["melainkan", "tetapi", "namun", "justru"]);

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim();
}

function tokens(value: string): string[] {
  return normalize(value)
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function containsUnnegatedTerm(purposeTokens: string[], term: string): boolean {
  const termTokens = tokens(term);
  if (termTokens.length === 0 || termTokens.length > purposeTokens.length) return false;

  for (let index = 0; index <= purposeTokens.length - termTokens.length; index++) {
    const candidate = purposeTokens.slice(index, index + termTokens.length);
    if (candidate.join(" ") !== termTokens.join(" ")) continue;

    const preceding = purposeTokens.slice(Math.max(0, index - 4), index);
    let lastContrast = -1;
    preceding.forEach((token, precedingIndex) => {
      if (CONTRAST_TERMS.has(token)) lastContrast = precedingIndex;
    });
    const relevant = preceding.slice(lastContrast + 1);
    if (!relevant.some((token) => NEGATION_TERMS.has(token))) return true;
  }
  return false;
}

export function informationRequestTorCategories(purpose: string): string[] {
  const purposeTokens = tokens(purpose);
  const categories: string[] = [];
  for (const [category, terms] of PURPOSE_RULES) {
    if (terms.some((term) => containsUnnegatedTerm(purposeTokens, term))) {
      categories.push(category);
    }
  }
  return categories;
}

export function torRequiredForPurpose(purpose: string): boolean {
  return informationRequestTorCategories(purpose).length > 0;
}

export const TOR_REQUIRED_MESSAGE =
  "ToR wajib diunggah karena tujuan penggunaan termasuk pengkajian, analisis, " +
  "pengawasan, kontrol sosial, penelitian, pengumpulan data, pendampingan, " +
  "tugas akhir, atau kegiatan sejenisnya.";
