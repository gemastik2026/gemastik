import type { LiveGovAgent } from "./live-agent";
import {
  INFORMATION_REQUEST_TOR_NOTICE,
  isInformationRequestOperation,
} from "./information-request-policy";
import { looksLikeKnowledgeQuestion } from "./intent-router";

type LiveSkill = LiveGovAgent["skills"][number];
type LiveDocumentField = LiveGovAgent["documentPolicies"][number]["documentFields"][number];

const WORKFLOW_REQUEST_PATTERN =
  /\b(ajuin|ajukan|mengajukan|pengajuan|daftar|kirim|buat(?:kan)?|mulai|isi(?:kan)?|proses(?:kan)?)\b/i;

const GENERIC_SKILL_TERMS = new Set(["pengajuan", "permohonan", "layanan"]);

const MIME_LABELS: Record<string, string> = {
  "application/pdf": "PDF",
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/msword": "DOC",
};

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("id-ID")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function tokens(value: string): string[] {
  return normalize(value).split(/\s+/).filter(Boolean);
}

function operationAliases(value: string): Set<string> {
  const aliases = new Set([value]);
  const separator = value.lastIndexOf("/");
  if (separator >= 0 && separator < value.length - 1) {
    aliases.add(value.slice(separator + 1));
  }
  return aliases;
}

function submissionToolForSkill(
  live: LiveGovAgent,
  skill: LiveSkill,
): LiveGovAgent["tools"][number] | undefined {
  const binding = skill.runtimeMetadata?.submissionTool;
  if (!binding) return undefined;
  const bindingAliases = operationAliases(binding);
  return live.tools.find((tool) => {
    if (!tool.available || !tool.mutation) return false;
    const toolAliases = new Set([
      ...operationAliases(tool.name),
      ...operationAliases(tool.runtimeName),
    ]);
    return [...bindingAliases].some((alias) => toolAliases.has(alias));
  });
}

function documentFieldsForSkill(
  live: LiveGovAgent,
  skill: LiveSkill,
): LiveDocumentField[] {
  const submissionTool = submissionToolForSkill(live, skill);
  if (!submissionTool) return [];

  const policies = submissionTool.documentPolicies.length > 0
    ? submissionTool.documentPolicies
    : live.documentPolicies.filter((policy) =>
      [...operationAliases(submissionTool.runtimeName)].some((alias) =>
        operationAliases(policy.operation).has(alias),
      ),
    );

  return policies
    .flatMap((policy) => policy.documentFields)
    .filter((document, index, documents) =>
      documents.findIndex((candidate) => candidate.fieldKey === document.fieldKey) === index,
    );
}

function skillScore(skill: LiveSkill, text: string): number {
  const normalizedText = normalize(text);
  const normalizedName = normalize(skill.name);
  const nameTerms = [...new Set(tokens(skill.name))]
    .filter((term) => !GENERIC_SKILL_TERMS.has(term));
  const textTerms = new Set(tokens(text));
  const nameMatches = nameTerms.filter((term) => textTerms.has(term)).length;
  const serviceCodeTerms = skill.runtimeMetadata?.serviceCode
    ? [...new Set(tokens(skill.runtimeMetadata.serviceCode.replaceAll("_", " ")))]
    : [];
  const serviceCodeMatches = serviceCodeTerms.filter((term) => textTerms.has(term)).length;

  let score = nameMatches * 10 + serviceCodeMatches * 5;
  if (normalizedName.length > 0 && normalizedText.includes(normalizedName)) score += 100;
  const servicePhrase = normalizedName.replace(/\bpublik\b/g, "").replace(/\s+/g, " ").trim();
  if (servicePhrase.length >= 8 && normalizedText.includes(servicePhrase)) score += 100;
  return score;
}

/**
 * Resolves an explicit service-start request without asking the model to
 * classify a service that the platform already has in its live catalog.
 */
export function resolveOpeningService(
  live: LiveGovAgent,
  text: string,
): LiveSkill | null {
  if (!WORKFLOW_REQUEST_PATTERN.test(text) || looksLikeKnowledgeQuestion(text)) return null;

  const ranked = live.skills
    .filter((skill) => skill.runtimeMetadata?.submissionTool)
    .map((skill) => ({ skill, score: skillScore(skill, text) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score);

  if (ranked.length === 0) return null;
  if (ranked.length > 1 && ranked[0]!.score === ranked[1]!.score) return null;
  return ranked[0]!.skill;
}

function humanize(value: string): string {
  if (value === "melihat_membaca") return "Melihat/Membaca";
  return value
    .replaceAll("_", " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1).toLowerCase()}`)
    .join(" ");
}

function humanizeDocumentLabel(field: LiveDocumentField): string {
  const label = field.label.trim() || field.fieldKey;
  return /^[a-z0-9]{2,5}$/i.test(label) && label === label.toLowerCase()
    ? label.toUpperCase()
    : humanize(label);
}

function formatMimeType(mimeType: string): string {
  const knownLabel = MIME_LABELS[mimeType.toLowerCase()];
  if (knownLabel) return knownLabel;
  const subtype = mimeType.split("/")[1]?.split("+")[0] ?? "format";
  return subtype.toUpperCase();
}

function formatBytes(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MB`;
  if (bytes % 1024 === 0) return `${bytes / 1024} KB`;
  return `${bytes} B`;
}

function formatFieldOptions(field: LiveSkill["fields"][number]): string {
  const options = field.validation.options;
  if (!options || options.length === 0) return "";
  return ` (Pilih salah satu: ${options.map(humanize).join(", ")})`;
}

function formatDocumentLine(field: LiveDocumentField): string {
  const marker = field.required ? " (*)" : " (opsional)";
  const formats = field.allowedMimeTypes.map(formatMimeType).join(", ");
  const quantity = field.maxFiles === 1
    ? "1 berkas"
    : `${field.minFiles}-${field.maxFiles} berkas`;
  return `${humanizeDocumentLabel(field)}${marker}: ${quantity}, format ${formats}, maksimal ${formatBytes(field.maxBytesPerFile)}.`;
}

/**
 * Renders the first service checklist from live metadata. This text is
 * intentionally produced by code so required markers and document formats
 * cannot be lost when the language model paraphrases the opening response.
 */
export function renderOpeningServiceRequirements(
  live: LiveGovAgent,
  skill: LiveSkill,
): string {
  const fields = [...skill.fields].sort(
    (left, right) => left.sortOrder - right.sortOrder || left.fieldKey.localeCompare(right.fieldKey),
  );
  const documents = documentFieldsForSkill(live, skill);
  const lines = [
    `Halo! Saya ${live.name}, siap membantu Anda dalam proses ${skill.name.toLocaleLowerCase("id-ID")}.`,
    "",
    "Untuk memulai proses ini, berikut dokumen dan data yang perlu kita lengkapi:",
  ];

  if (documents.length > 0) {
    lines.push(
      "",
      "Dokumen:",
      "",
      ...documents.map((document) => `- ${formatDocumentLine(document)}`),
    );
    if (isInformationRequestOperation(skill.runtimeMetadata?.submissionTool ?? "")) {
      lines.push("", INFORMATION_REQUEST_TOR_NOTICE);
    }
  }

  if (fields.length > 0) {
    lines.push(
      "",
      "Data formulir:",
      "",
      ...fields.map((field) =>
        `- ${field.label}${field.required ? " *" : ""}${formatFieldOptions(field)}`,
      ),
    );
  }

  lines.push("", "Silakan berikan data Anda secara bertahap atau sekaligus.");
  return lines.join("\n");
}

export function openingServiceTokenEvents(
  text: string,
): Array<{ version: 1; type: "token"; delta: string }> {
  const events: Array<{ version: 1; type: "token"; delta: string }> = [];
  for (let index = 0; index < text.length; index += 2_000) {
    events.push({ version: 1, type: "token", delta: text.slice(index, index + 2_000) });
  }
  return events;
}
