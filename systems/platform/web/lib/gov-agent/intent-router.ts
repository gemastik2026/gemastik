import "server-only";

import { Agent, run, type Model } from "@openai/agents";
import { z } from "zod";
import type { LiveGovAgent } from "./live-agent";
import { GOV_AGENT_MODEL } from "./sdk-bootstrap";

type LiveSkill = LiveGovAgent["skills"][number];

export type GovAgentIntentKind =
  | "service_start"
  | "knowledge_question"
  | "status_lookup"
  | "ambiguous";

export type GovAgentIntent = {
  kind: GovAgentIntentKind;
  skill: LiveSkill | null;
  confidence: number;
  source: "llm" | "fallback";
};

export type GovAgentIntentClassifier = (input: {
  text: string;
  live: LiveGovAgent;
  model?: Model | string;
  signal: AbortSignal;
}) => Promise<GovAgentIntent>;

const SERVICE_START_PATTERN =
  /\b(ajuin|ajukan|mengajukan|ngajukan|ngajuin|pengajuan|daftar|mendaftar|kirim(?:kan)?|submit|buat(?:kan)?|bikin|mulai(?:kan)?|isi(?:kan)?|proses(?:kan)?|mohon(?:kan)?)\b/i;
const DIRECT_SERVICE_ACTION_PATTERN =
  /\b(?:mau|mo|ingin|hendak|pengen|bermaksud|akan)\s+(?:untuk\s+)?(?:mengajukan|ajukan|ajuin|ngajukan|ngajuin|pengajuan|mendaftar|daftar|kirim(?:kan)?|submit|buat(?:kan)?|bikin|mulai(?:kan)?|isi(?:kan)?|proses(?:kan)?)\b|\b(?:tolong|mohon)\s+(?:bantu\s+)?(?:mengajukan|ajukan|ajuin|ngajukan|ngajuin|daftarkan|submit|buatkan|bikin|kirimkan)\b|^(?:ajukan|ajuin|ngajukan|ngajuin|daftarkan|submit|buatkan|bikin|kirimkan)\b/i;
const STATUS_LOOKUP_PATTERN =
  /\b(?:cek|periksa|pantau)\s+(?:status|proses|perkembangan)(?:\s+(?:permohonan|pengajuan|tiket))?|\blacak(?:\s+(?:status|permohonan|pengajuan))?|\btracking(?:\s+(?:status|permohonan|pengajuan))?|\bstatus(?:nya)?\s+(?:sekarang|saat\s+ini|sudah|belum|bagaimana|gimana|apa)\b|\bperkembangan(?:nya)?\s+(?:sekarang|bagaimana|gimana|apa)\b|\b(?:sudah|belum)\s+(?:diproses|dijawab|selesai)\b/i;
const KNOWLEDGE_QUESTION_PATTERN =
  /\b(?:apakah|bagaimana(?:\s+cara)?|bisakah|bolehkah|cara|jelaskan|syarat|persyaratan|ketentuan|prosedur|alur|berapa\s+(?:lama|banyak|jumlah)|kapan|di\s+mana|dimana|mengapa|kenapa|terbaru|analisis)\b|\bapa\s+(?:syarat|persyaratan|ketentuan|prosedur|alur|dokumen|waktu|lama|nomor|alamat|kontak|informasi)\b/i;
const EXPLICIT_DESIRE_PATTERN =
  /\b(?:saya|aku|kami|kita|gua|gue|gw|pemohon)\s+(?:mau|mo|ingin|hendak|pengen|bermaksud|akan|mohon|tolong)\b/i;
const LLM_INTENT_CONFIDENCE_THRESHOLD = 0.75;

export const INTENT_CLARIFICATION_MESSAGE = [
  "Saya belum cukup memahami tujuan Anda.",
  "Apakah Anda ingin:",
  "- mengajukan permohonan atau layanan baru;",
  "- mengecek status permohonan yang sudah diajukan; atau",
  "- mengetahui prosedur, persyaratan, atau informasi terkait?",
  "",
  "Silakan jelaskan salah satu tujuan tersebut agar saya dapat membantu dengan tepat.",
].join("\n");
const GENERIC_SERVICE_TERMS = new Set([
  "ajuin",
  "ajukan",
  "mengajukan",
  "ngajukan",
  "ngajuin",
  "pengajuan",
  "daftar",
  "mendaftar",
  "kirim",
  "kirimkan",
  "submit",
  "buat",
  "buatkan",
  "bikin",
  "mulai",
  "mulaiakan",
  "isikan",
  "isi",
  "proses",
  "proseskan",
  "mohon",
  "mohonkan",
  "permohonan",
  "layanan",
  "informasi",
  "publik",
]);

const intentOutputSchema = z.object({
  intent: z.enum(["service_start", "knowledge_question", "status_lookup", "ambiguous"]),
  serviceCode: z.string().nullable(),
  confidence: z.number().min(0).max(1),
});

type IntentOutput = z.infer<typeof intentOutputSchema>;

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

/**
 * Older persisted PPID skill rows do not have serviceCode in runtimeMetadata.
 * Keep routing compatible with those rows while bootstrap catches up. This
 * is only a routing alias; it does not alter the live service configuration.
 */
export function serviceCodeForRouting(skill: LiveSkill): string | null {
  const declared = skill.runtimeMetadata?.serviceCode;
  if (declared) return declared;
  const name = normalize(skill.name);
  if (name.includes("permohonan informasi")) return "information_request";
  if (name.includes("keberatan")) return "objection";
  if (name.includes("status") || name.includes("lacak") || name.includes("pelacakan")) {
    return "status_lookup";
  }
  return null;
}

function hasUsableSubmissionTool(
  live: LiveGovAgent,
  skill: LiveSkill,
): boolean {
  const binding = skill.runtimeMetadata?.submissionTool;
  if (!binding) return false;
  const bindingAliases = operationAliases(binding);
  return live.tools.some((tool) => {
    if (!tool.available || !tool.mutation) return false;
    const toolAliases = new Set([
      ...operationAliases(tool.name),
      ...operationAliases(tool.runtimeName),
    ]);
    return [...bindingAliases].some((alias) => toolAliases.has(alias));
  });
}

/**
 * The router is only allowed to choose a service from this live catalog. A
 * stale or hallucinated service code therefore cannot open a workflow.
 */
export function eligibleSubmissionSkills(live: LiveGovAgent): LiveSkill[] {
  return live.skills.filter((skill) => hasUsableSubmissionTool(live, skill));
}

export type GovAgentRoutingSignals = {
  explicitServiceAction: boolean;
  explicitStatusLookup: boolean;
  knowledgeCue: boolean;
  explicitKnowledgeQuestion: boolean;
  conflictingActionAndKnowledge: boolean;
};

function hasDirectServiceAction(text: string): boolean {
  const normalized = text.trim();
  if (!normalized || !DIRECT_SERVICE_ACTION_PATTERN.test(normalized)) return false;

  // "Bagaimana cara mengajukan ..." describes the procedure, not an
  // instruction to open a submission workflow. Direct desire/imperative
  // wording remains an action even if the user also asks a follow-up question.
  const howToOnly = /\b(?:bagaimana(?:\s+cara)?|cara)\b/i.test(normalized)
    && !EXPLICIT_DESIRE_PATTERN.test(normalized)
    && !/\b(?:tolong|mohon)\s+(?:bantu\s+)?(?:ajukan|ajuin|ngajukan|ngajuin|daftarkan|submit|buatkan|bikin)\b/i.test(normalized);
  return !howToOnly;
}

function hasKnowledgeCue(text: string): boolean {
  return KNOWLEDGE_QUESTION_PATTERN.test(text.trim());
}

export function detectGovAgentRoutingSignals(text: string): GovAgentRoutingSignals {
  const explicitServiceAction = hasDirectServiceAction(text);
  const explicitStatusLookup = STATUS_LOOKUP_PATTERN.test(text.trim());
  const knowledgeCue = hasKnowledgeCue(text);
  const conflictingActionAndKnowledge = explicitServiceAction && knowledgeCue;

  return {
    explicitServiceAction,
    explicitStatusLookup,
    knowledgeCue,
    explicitKnowledgeQuestion: knowledgeCue
      && !explicitServiceAction
      && !explicitStatusLookup,
    conflictingActionAndKnowledge,
  };
}

function serviceScore(skill: LiveSkill, text: string): number {
  const textTerms = new Set(tokens(text));
  const name = normalize(skill.name);
  const nameTerms = [...new Set(tokens(skill.name))]
    .filter((term) => !GENERIC_SERVICE_TERMS.has(term));
  const descriptionTerms = [...new Set(tokens(skill.description))]
    .filter((term) => !GENERIC_SERVICE_TERMS.has(term));
  const routingServiceCode = serviceCodeForRouting(skill);
  const serviceCodeTerms = routingServiceCode
    ? tokens(routingServiceCode.replaceAll("_", " "))
    : [];
  const nameMatches = nameTerms.filter((term) => textTerms.has(term)).length;
  const descriptionMatches = descriptionTerms.filter((term) => textTerms.has(term)).length;
  const codeMatches = serviceCodeTerms.filter((term) => textTerms.has(term)).length;

  let score = nameMatches * 10 + descriptionMatches * 2 + codeMatches * 5;
  if (name.length > 0 && normalize(text).includes(name)) score += 100;
  const servicePhrase = name.replace(/\bpublik\b/g, "").replace(/\s+/g, " ").trim();
  if (servicePhrase.length >= 8 && normalize(text).includes(servicePhrase)) score += 100;
  return score;
}

function selectFallbackSkill(
  live: LiveGovAgent,
  text: string,
): LiveSkill | null {
  const skills = eligibleSubmissionSkills(live);
  if (skills.length === 0) return null;

  const ranked = skills
    .map((skill) => ({ skill, score: serviceScore(skill, text) }))
    .sort((left, right) => right.score - left.score);
  if (ranked[0]!.score > 0) {
    if (ranked.length > 1 && ranked[0]!.score === ranked[1]!.score) return null;
    return ranked[0]!.skill;
  }
  return skills.length === 1 ? skills[0]! : null;
}

/**
 * Distinguishes an actual request to start a workflow from a question about
 * how the workflow works. First-person desire phrases such as “saya mau” or
 * “saya ingin” keep their action meaning even when they end with a question
 * mark; “bagaimana cara mengajukan” remains a knowledge question.
 */
export function looksLikeKnowledgeQuestion(text: string): boolean {
  return detectGovAgentRoutingSignals(text).explicitKnowledgeQuestion;
}

export function looksLikeStatusLookup(text: string): boolean {
  return detectGovAgentRoutingSignals(text).explicitStatusLookup;
}

export function hasExplicitWorkflowIntent(text: string): boolean {
  return SERVICE_START_PATTERN.test(text.trim()) || STATUS_LOOKUP_PATTERN.test(text.trim());
}

export function shouldAttemptIntentClassification(text: string): boolean {
  // This is only an empty-input guard, not a deterministic route decision.
  // Every meaningful first-turn message should reach the structured intent
  // classifier so informal service names are not filtered out before the LLM
  // sees them. The local rules remain available only as a failure fallback.
  return normalize(text).length > 0;
}

function fallbackIntent(live: LiveGovAgent, text: string): GovAgentIntent {
  const signals = detectGovAgentRoutingSignals(text);

  // A mixed direct action and how-to question does not have a safe single
  // route. Do not silently open a workflow or search the knowledge base.
  if (signals.conflictingActionAndKnowledge) {
    return { kind: "ambiguous", skill: null, confidence: 0.5, source: "fallback" };
  }

  // A direct action is more specific than a generic status phrase. This is
  // important for requests such as filing an objection about an old ticket.
  if (signals.explicitServiceAction) {
    const skill = selectFallbackSkill(live, text);
    return {
      kind: skill ? "service_start" : "ambiguous",
      skill,
      confidence: skill ? 0.82 : 0.5,
      source: "fallback",
    };
  }

  if (signals.explicitStatusLookup) {
    return { kind: "status_lookup", skill: null, confidence: 0.86, source: "fallback" };
  }

  if (signals.explicitKnowledgeQuestion) {
    return { kind: "knowledge_question", skill: null, confidence: 0.78, source: "fallback" };
  }

  return { kind: "ambiguous", skill: null, confidence: 0.5, source: "fallback" };
}

export function classifyGovAgentIntentFallback(input: {
  text: string;
  live: LiveGovAgent;
}): GovAgentIntent {
  return fallbackIntent(input.live, input.text);
}

function serviceCatalog(live: LiveGovAgent): string {
  const skills = eligibleSubmissionSkills(live);
  if (skills.length === 0) return "(tidak ada service submission yang tersedia)";
  return skills.map((skill) => [
    `serviceCode=${serviceCodeForRouting(skill) ?? "(tanpa kode)"}`,
    `name=${skill.name}`,
    `description=${skill.description || "(tanpa deskripsi)"}`,
  ].join("; ")).join("\n");
}

function selectLlmSkill(
  live: LiveGovAgent,
  output: IntentOutput,
): LiveSkill | null {
  if (output.intent !== "service_start") return null;
  const skills = eligibleSubmissionSkills(live);
  if (output.serviceCode) {
    return skills.find((skill) =>
      serviceCodeForRouting(skill) === output.serviceCode,
    ) ?? null;
  }
  return skills.length === 1 ? skills[0] ?? null : null;
}

function validatedLlmIntent(
  live: LiveGovAgent,
  output: unknown,
): GovAgentIntent | null {
  const parsed = intentOutputSchema.safeParse(output);
  if (!parsed.success) return null;
  const value = parsed.data;
  const skill = selectLlmSkill(live, value);
  if (value.intent === "service_start" && !skill) return null;
  return {
    kind: value.intent,
    skill,
    confidence: value.confidence,
    source: "llm",
  };
}

export function preferSafeGovAgentIntent(
  fallback: GovAgentIntent,
  llm: GovAgentIntent,
  text = "",
): GovAgentIntent {
  const signals = detectGovAgentRoutingSignals(text);
  const usableLlm = llm.source === "llm"
    && llm.kind !== "ambiguous"
    && llm.confidence >= LLM_INTENT_CONFIDENCE_THRESHOLD;

  // A specific, read-only status signal must not be diverted to a generic
  // knowledge answer. A direct service action is handled by the next rule so
  // an objection request about an old ticket remains a service start.
  if (signals.explicitStatusLookup && !signals.explicitServiceAction) {
    if (fallback.kind === "status_lookup") {
      return usableLlm && llm.kind === "status_lookup" ? llm : fallback;
    }
  }

  // Direct action and how-to language in one turn is genuinely ambiguous.
  if (signals.conflictingActionAndKnowledge) {
    return { kind: "ambiguous", skill: null, confidence: 0.5, source: "fallback" };
  }

  // A specific direct action is a workflow boundary. Prefer a valid LLM
  // service selection when it agrees with the deterministic live-catalog
  // selection; conflicting service selections must be clarified rather than
  // silently choosing one.
  if (signals.explicitServiceAction) {
    if (fallback.kind === "service_start" && fallback.skill) {
      if (usableLlm && llm.kind === "service_start" && llm.skill) {
        const fallbackCode = serviceCodeForRouting(fallback.skill);
        const llmCode = serviceCodeForRouting(llm.skill);
        if (
          (fallbackCode && fallbackCode === llmCode)
          || fallback.skill.id === llm.skill.id
        ) return llm;
        return { kind: "ambiguous", skill: null, confidence: 0.5, source: "fallback" };
      }
      return fallback;
    }
    if (usableLlm && llm.kind === "service_start" && llm.skill) return llm;
    return { kind: "ambiguous", skill: null, confidence: 0.5, source: "fallback" };
  }

  if (usableLlm) {
    // Generic knowledge cues are not allowed to override a valid LLM route.
    // The narrow status guard above is the only non-mutating exception.
    if (signals.explicitKnowledgeQuestion && llm.kind === "service_start") {
      return fallback.kind === "knowledge_question"
        ? fallback
        : { kind: "ambiguous", skill: null, confidence: 0.5, source: "fallback" };
    }
    return llm;
  }

  // Only a specific deterministic fallback may resolve an uncertain model;
  // otherwise preserve ambiguity and ask the citizen for clarification.
  return fallback;
}

function logIntentRouterFallback(input: {
  reason: "aborted" | "invalid_output" | "error";
  elapsedMs: number;
  outputType?: string;
  errorName?: string;
  errorCode?: string;
}): void {
  console.warn("gov-agent intent router fallback", input);
}

/**
 * Classifies only the turn intent; it does not expose tools and cannot submit
 * anything. Structured output is validated and every invalid/model failure
 * falls back to the live-catalog-aware local classifier. Resolution between a
 * valid LLM result and deterministic signals is performed by the turn runner
 * so it happens exactly once for a production turn.
 */
export const classifyGovAgentIntent: GovAgentIntentClassifier = async ({
  text,
  live,
  model,
  signal,
}) => {
  const startedAt = Date.now();
  const fallback = fallbackIntent(live, text);
  if (signal.aborted) {
    logIntentRouterFallback({ reason: "aborted", elapsedMs: Date.now() - startedAt });
    return fallback;
  }

  const classifier = new Agent({
    name: "gov-intent-router",
    instructions: [
      "Anda adalah router intent untuk Gov-Agent PPID.",
      "Klasifikasikan satu pesan warga saja; jangan menjawab pertanyaan dan jangan menjalankan tool.",
      "service_start berarti warga benar-benar ingin memulai atau membuat pengajuan layanan, termasuk bahasa informal seperti 'ngajuin', 'mau daftar', atau 'bikin permohonan'.",
      "knowledge_question berarti warga meminta penjelasan, syarat, prosedur, aturan, atau cara; frasa 'bagaimana cara mengajukan' bukan service_start.",
      "status_lookup berarti warga meminta status/tracking/nomor tiket yang sudah ada.",
      "ambiguous berarti maksudnya belum cukup jelas.",
      "Untuk service_start, pilih serviceCode hanya dari katalog live berikut. Jangan membuat kode baru.",
      "Kembalikan output terstruktur sesuai schema; serviceCode harus null jika intent bukan service_start.",
      "KATALOG SERVICE LIVE:",
      serviceCatalog(live),
    ].join("\n"),
    model: model ?? GOV_AGENT_MODEL,
    outputType: intentOutputSchema,
    modelSettings: {
      temperature: 0,
      parallelToolCalls: false,
    },
  });

  try {
    const result = await run(classifier, text, { maxTurns: 1, signal });
    const llmIntent = validatedLlmIntent(live, result.finalOutput);
    if (!llmIntent) {
      logIntentRouterFallback({
        reason: "invalid_output",
        elapsedMs: Date.now() - startedAt,
        outputType: typeof result.finalOutput,
      });
      return fallback;
    }
    return llmIntent;
  } catch (error) {
    const record = error !== null && typeof error === "object"
      ? error as { name?: unknown; code?: unknown }
      : null;
    logIntentRouterFallback({
      reason: "error",
      elapsedMs: Date.now() - startedAt,
      errorName: typeof record?.name === "string" ? record.name : undefined,
      errorCode: typeof record?.code === "string" ? record.code : undefined,
    });
    return fallback;
  }
};
