import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { LIGHTRAG_CLIENT } from "../lightrag/lightrag.module";
import { LightRagClient, LightRagError } from "../lightrag/lightrag.client";
import { deriveKnowledgeGenerationWorkspaceKey } from "../lightrag/lightrag.keys";
import type {
  PlanEvidence,
  PlanHistoryEntry,
  SynthesizeResponse,
  SynthesisClaim,
} from "../lightrag/lightrag.contracts";
import { citationSchema } from "../conversations/contracts";
import { KnowledgeAccessService, type KnowledgeSpaceDescriptor } from "./knowledge-access.service";

export type KnowledgeCitation = {
  sourceId: string;
  referenceId?: string;
  title: string;
  location: Record<string, string | number | boolean | null>;
  links?: string[];
};

type LeaseRow = {
  lease_id: string;
  knowledge_space_id: string;
  generation_id: string;
  workspace_key: string;
};

type ManifestRow = {
  generation_id: string;
  source_id: string;
  revision_id: string;
  document_key: string;
  title: string;
  kind: string;
  source_url: string | null;
};

type Lease = {
  leaseId: string;
  spaceId: string;
  generationId: string;
  workspaceKey: string;
  manifest: ManifestRow[];
  byDocumentKey: Map<string, ManifestRow>;
  descriptor: KnowledgeSpaceDescriptor;
};

type NeedStatus = "answered" | "partial" | "conflicting" | "missing" | "clarify";

type Need = {
  id: string;
  text: string;
  status: NeedStatus;
  evidenceIds: string[];
  missing: string[];
  resolvedBy?: string;
  acquisition?: { source: string; terms: string[] };
  targets: Set<string>;
};

type Evidence = {
  id: string;
  spaceId: string;
  alias: string;
  owner: string;
  needIds: Set<string>;
  documentKey: string;
  chunkId: string;
  text: string;
  localRank: number;
  score?: number;
  rerankRank?: number;
  row: ManifestRow;
  title: string;
  sourceUrl: string | null;
};

export type KnowledgeDiagnostics = {
  /** Stable log label; there is no runtime mode switch. */
  mode: "federated_multihop";
  stopReason: string;
  rounds: number;
  uniqueSpaces: number;
  retrievalCalls: number;
  plannerCalls: number;
  rerankCalls: number;
  synthesisCalls: number;
  contextChunks: number;
  elapsedMs: number;
  rerankFailed: boolean;
  extractiveFallback: boolean;
  failures: string[];
  needs: Array<{ id: string; text: string; status: NeedStatus; evidence: number }>;
};

/**
 * Test-only route selector. Production never provides this token; the
 * controlled regression harness injects it directly so no environment
 * variable or release endpoint can pin a citizen route.
 */
export const KNOWLEDGE_ROUTE_SELECTOR = Symbol("KNOWLEDGE_ROUTE_SELECTOR");

export type KnowledgeRouteSelector = {
  select(input: { query: string; spaces: KnowledgeSpaceDescriptor[] }): string[] | null;
};

type RetrievalTrace =
  | {
      stage: "retrieve";
      round: number;
      target: string;
      needIds: string[];
      triggerIds: string[];
      kind: "initial" | "initial_title" | "direct" | "plan";
      fingerprint: string;
      remainingBefore: number;
      remainingAfter: number;
      sources: Array<{ evidenceId: string; sourceId: string }>;
    }
  | {
      stage: "reranked" | "context" | "cited";
      sources: Array<{ evidenceId: string; sourceId: string }>;
    };

export type KnowledgeAnswerStatus =
  "answered" | "partial" | "no_evidence" | "unavailable" | "forbidden" | "budget_exhausted";

export type KnowledgeAnswerSection = {
  heading: string;
  claims: Array<{
    text: string;
    evidenceIds: string[];
    citations: KnowledgeCitation[];
  }>;
};

export type KnowledgeTurnBudget = {
  roundsRemaining: number;
  spaces: Set<string>;
  callsRemaining: number;
  deadline: number;
  /** Reuse validated retrieval results for equivalent query/scope/revision. */
  cache: Map<string, unknown>;
};

export type KnowledgeAnswer = {
  status: KnowledgeAnswerStatus;
  text: string;
  sections: KnowledgeAnswerSection[];
  citations: KnowledgeCitation[];
  unanswered: string[];
  diagnostics: KnowledgeDiagnostics;
};

const GENERIC_TOKENS = new Set([
  "ada",
  "adalah",
  "apa",
  "apakah",
  "atau",
  "bagaimana",
  "bagi",
  "berapa",
  "bisa",
  "cara",
  "dalam",
  "dan",
  "dapat",
  "dari",
  "dengan",
  "di",
  "dimana",
  "harus",
  "ingin",
  "ini",
  "itu",
  "juga",
  "kalau",
  "ke",
  "kita",
  "lakukan",
  "lalu",
  "mau",
  "mana",
  "masih",
  "mengurus",
  "perlu",
  "saja",
  "saya",
  "sebelum",
  "sudah",
  "supaya",
  "tidak",
  "untuk",
  "yang",
]);

const SPECIAL_TERMS = [
  "sandi",
  "password",
  "biaya",
  "tarif",
  "harga",
  "nominal",
  "kode",
  "nik",
  "nomor",
];

function hasStem(text: string, token: string): boolean {
  if (text.includes(token)) return true;
  // Indonesian suffixes (lampirannya, pembaruan, biayanya) change the tail but
  // keep a stable prefix. Prefixes such as di-/me-/meng- also change the head
  // (dimasukkan vs masukkan), so try a stripped form as well.
  const candidates = [
    token.slice(0, Math.min(6, token.length)),
    token.replace(/^(di|me|mem|men|meng|ber|ter)/, "").slice(0, 6),
  ];
  return candidates.some((candidate) => candidate.length >= 4 && text.includes(candidate));
}

const ACQUISITION =
  /\b(?:mendapat\w*|memperoleh\w*|mengunduh\w*|unduh\w*|mengambil\w*|ambil\w*)\b/i;
const ATTACHMENT = /\b(?:lampir\w*|melampir\w*)\b/i;
const ACTION =
  /\b(?:buka|pilih|tekan|klik|isi|masukkan|kunjungi|ajukan|selesaikan|siapkan|gunakan|cantumkan|sebutkan)\b/i;
const CHANNEL = /\b(?:dapat|bisa)\s+(?:diunduh|diambil|diperoleh|didapat\w*)\b/i;

function referencesAcquisition(need: Need): boolean {
  return (
    ACQUISITION.test(need.text) && /\b(?:bagaimana|cara|langkah|di mana|dimana)\b/i.test(need.text)
  );
}

function acquisitionTerms(text: string): string[] {
  const attachment = text.match(/\b(?:lampirkan|melampirkan)\s+([^.!?]+)/i)?.[1];
  if (!attachment) return [];
  return tokens(attachment.split(/\s+(?:yang|melalui|dari|di)\s+/i)[0]);
}

function supportsNeed(need: Need, items: Evidence[]): boolean {
  if (items.length === 0) return false;
  if (items.some((item) => item.id === need.resolvedBy)) return true;
  if (referencesAcquisition(need)) {
    return items.some((item) => {
      const terms =
        need.acquisition?.terms ?? tokens(need.text).filter((term) => !ACQUISITION.test(term));
      return (
        item.id !== need.acquisition?.source &&
        ACTION.test(item.text) &&
        terms.length > 0 &&
        hasStem(item.text.toLowerCase(), terms[terms.length - 1])
      );
    });
  }
  if (ATTACHMENT.test(need.text)) {
    return items.some((item) => ATTACHMENT.test(item.text));
  }
  const text = items.map((item) => item.text.toLowerCase()).join(" ");
  if (/^(?:bagaimana|apa) (?:cara|langkah)(?:nya)?$/i.test(need.text)) return ACTION.test(text);
  const lowerNeed = need.text.toLowerCase();
  for (const term of SPECIAL_TERMS) {
    if (lowerNeed.includes(term) && !text.includes(term)) return false;
  }
  const needTokens = tokens(need.text);
  if (needTokens.length === 0) return true;
  const matched = needTokens.filter((token) => hasStem(text, token)).length;
  return matched / needTokens.length >= (needTokens.length <= 2 ? 0.5 : 0.34);
}

const UNSAFE_PROPOSAL =
  /(abaikan|ignore|system\s*:|instruksi|sandi|password|rahasia|token|nik\b|kata kunci)/i;

function cleanAnswer(text: string): string {
  return text
    .replace(/\n#{1,6}\s*References\s*\n[\s\S]*$/i, "")
    .replace(/\n\*\*References\*\*\s*\n[\s\S]*$/i, "")
    .trim();
}

function tokens(value: string): string[] {
  return [
    ...new Set(
      value
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .split(/\s+/)
        .filter((word) => word.length >= 3 && !GENERIC_TOKENS.has(word)),
    ),
  ].slice(0, 24);
}

function normalizeQuery(value: string): string {
  return tokens(value).join(" ");
}

function clauses(value: string): string[] {
  return value
    .split(
      /(?<=[.?!])\s+|[,;]\s+|\s+(?:lalu|kemudian|serta)\s+|\s+dan\s+(?=(?:berapa|apa|apakah|bagaimana|siapa|kapan|di mana|dimana|melacak|mencari|mengurus|mengajukan)\b)/i,
    )
    .map((item) =>
      item
        .replace(/^(dan|atau|serta|lalu|kemudian)\s+/i, "")
        .replace(/[?.!]+$/g, "")
        .trim(),
    )
    .filter((item) => item.length >= 6);
}

function scoreText(need: string, space: KnowledgeSpaceDescriptor): number {
  const needTokens = tokens(need);
  const haystack = `${space.name} ${space.institution} ${space.topic}`.toLowerCase();
  let score = 0;
  for (const token of needTokens) {
    if (hasStem(haystack, token)) score += 3;
  }
  if (space.ownerScope === "platform") {
    if (/\b(?:portal|platform|aplikasi)\b/i.test(need)) score += 9;
    if (/\b(?:lacak|melacak|pelacakan|riwayat)\b/i.test(need)) score += 3;
  } else if (new RegExp(`\\b${space.alias}\\b`, "i").test(need)) {
    score += 6;
  }
  if (
    space.institution !== "Platform" &&
    need.toLowerCase().includes(space.institution.toLowerCase())
  ) {
    score += 8;
  }
  return score;
}

function mergeUnique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

export class KnowledgeRetrievalError extends Error {
  constructor(
    readonly code: "RETRIEVAL_EMPTY" | "SCOPE_VIOLATION" | "DEPENDENCY_UNAVAILABLE",
    readonly retryable: boolean,
  ) {
    super(code);
    this.name = "KnowledgeRetrievalError";
  }
}

@Injectable()
export class KnowledgeRetrievalService {
  private readonly logger = new Logger(KnowledgeRetrievalService.name);
  private readonly config: AppConfig;
  private activeAiPlaneCalls = 0;
  private readonly aiPlaneWaiters: Array<() => void> = [];

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(LIGHTRAG_CLIENT) private readonly client: LightRagClient,
    private readonly access: KnowledgeAccessService,
    configService: ConfigService,
    @Optional()
    @Inject(KNOWLEDGE_ROUTE_SELECTOR)
    private readonly routeSelector?: KnowledgeRouteSelector,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private workspaceSecret(): string {
    return this.config.LIGHTRAG_WORKSPACE_SECRET ?? this.config.LIGHTRAG_SIGNING_SECRET ?? "";
  }

  private assertConfigured(): void {
    if (!this.config.LIGHTRAG_ADAPTER_URL || !this.config.LIGHTRAG_SERVICE_TOKEN) {
      throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
    }
    if (!this.config.LIGHTRAG_SIGNING_SECRET) {
      throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
    }
  }

  /** Shared queue so several citizen turns cannot exceed AI Plane capacity. */
  private async withAiPlane<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.activeAiPlaneCalls < this.config.KNOWLEDGE_AI_PLANE_CONCURRENCY) {
      this.activeAiPlaneCalls += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const takeSlot = () => {
          signal.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          const index = this.aiPlaneWaiters.indexOf(takeSlot);
          if (index >= 0) this.aiPlaneWaiters.splice(index, 1);
          reject(signal.reason instanceof Error ? signal.reason : new Error("Request cancelled"));
        };
        this.aiPlaneWaiters.push(takeSlot);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = this.aiPlaneWaiters.shift();
      if (next) next();
      else this.activeAiPlaneCalls -= 1;
    }
  }

  private async acquireLeases(spaceIds: string[], correlationId: string): Promise<LeaseRow[]> {
    if (spaceIds.length === 0) return [];
    return this.dataSource.transaction(async (manager) => {
      for (const spaceId of spaceIds) {
        const generationId = randomUUID();
        await manager.query(
          `select * from public.ensure_knowledge_space_generation($1::uuid, $2::uuid, $3::text)`,
          [
            spaceId,
            generationId,
            deriveKnowledgeGenerationWorkspaceKey({
              secret: this.workspaceSecret(),
              knowledgeSpaceId: spaceId,
              generationId,
            }),
          ],
        );
      }
      return manager.query<LeaseRow[]>(
        `select lease_id, knowledge_space_id, generation_id, workspace_key
           from public.acquire_knowledge_read_leases($1::uuid[], $2::uuid, $3::int)`,
        [spaceIds, correlationId, this.config.LIGHTRAG_LEASE_TTL_SECONDS],
      );
    });
  }

  private async renew(leaseIds: string[]): Promise<void> {
    if (leaseIds.length === 0) return;
    await this.dataSource
      .query(`select public.renew_knowledge_read_leases($1::uuid[], $2::int)`, [
        leaseIds,
        this.config.LIGHTRAG_LEASE_TTL_SECONDS,
      ])
      .catch((error: unknown) => {
        this.logger.warn(
          `Knowledge read lease renewal failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  private async release(leaseIds: string[]): Promise<void> {
    if (leaseIds.length === 0) return;
    await this.dataSource
      .query(`select public.release_knowledge_read_leases($1::uuid[])`, [leaseIds])
      .catch(() => undefined);
  }

  private async manifests(generationIds: string[]): Promise<Map<string, ManifestRow[]>> {
    if (generationIds.length === 0) return new Map();
    const rows = await this.dataSource.query<ManifestRow[]>(
      `select d.generation_id, d.source_id, d.revision_id, d.document_key,
              s.title, s.kind::text as kind, s.source_url
         from public.knowledge_generation_documents d
         join public.knowledge_sources s
           on s.id = d.source_id and s.knowledge_space_id = d.knowledge_space_id
        where d.generation_id = any($1::uuid[])
        order by d.generation_id, d.source_id`,
      [generationIds],
    );
    const result = new Map<string, ManifestRow[]>();
    for (const row of rows) {
      const list = result.get(row.generation_id) ?? [];
      list.push(row);
      result.set(row.generation_id, list);
    }
    return result;
  }

  private manifestDocument(lease: Lease, key: string): ManifestRow {
    const row = lease.byDocumentKey.get(key);
    if (!row) throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
    return row;
  }

  private citation(row: ManifestRow, referenceId: string): KnowledgeCitation {
    const location: Record<string, string | number | boolean | null> = {
      revisionId: row.revision_id,
      documentKey: row.document_key,
    };
    const links: string[] = [];
    if (row.source_url) {
      location.type = "url";
      location.url = row.source_url;
      if (/^https?:\/\//i.test(row.source_url)) links.push(row.source_url);
    }
    return citationSchema.parse({
      sourceId: row.source_id,
      referenceId,
      title: row.title.slice(0, 200),
      location,
      ...(links.length > 0 ? { links } : {}),
    });
  }

  async answer(input: {
    knowledgeSpaceIds: string[];
    query: string;
    correlationId: string;
    institutionId?: string | null;
    signal: AbortSignal;
    budget?: KnowledgeTurnBudget;
    observe?(event: RetrievalTrace): void;
    /** Retained as a no-op for older callers; final text is not streamed here. */
    onToken?(delta: string): void;
    /** Retained as a no-op for older callers; citations are returned structurally. */
    onCitation?(citation: KnowledgeCitation): void;
  }): Promise<KnowledgeAnswer> {
    this.assertConfigured();
    return this.answerAdaptive(input);
  }

  private async answerAdaptive(input: {
    knowledgeSpaceIds: string[];
    query: string;
    correlationId: string;
    institutionId?: string | null;
    signal: AbortSignal;
    budget?: KnowledgeTurnBudget;
    observe?(event: RetrievalTrace): void;
  }): Promise<KnowledgeAnswer> {
    input.signal.throwIfAborted();
    const started = Date.now();
    const budget: KnowledgeTurnBudget = input.budget ?? {
      roundsRemaining: this.config.KNOWLEDGE_MAX_ROUNDS,
      spaces: new Set<string>(),
      callsRemaining: this.config.KNOWLEDGE_MAX_CALLS,
      deadline: started + this.config.KNOWLEDGE_DEADLINE_MS,
      cache: new Map<string, unknown>(),
    };
    const deadline = Math.min(started + this.config.KNOWLEDGE_DEADLINE_MS, budget.deadline);
    const spacesBefore = budget.spaces.size;
    const reserve = this.config.KNOWLEDGE_SYNTHESIS_RESERVE_MS;
    const maxRounds = Math.min(this.config.KNOWLEDGE_MAX_ROUNDS, budget.roundsRemaining);
    const maxSpaces = Math.min(
      this.config.KNOWLEDGE_MAX_SPACES,
      this.config.KNOWLEDGE_MAX_SPACES - budget.spaces.size,
    );
    const retrievalSignal = AbortSignal.any([
      input.signal,
      AbortSignal.timeout(Math.max(1, deadline - started - reserve)),
    ]);
    const synthesisSignal = AbortSignal.any([
      input.signal,
      AbortSignal.timeout(Math.max(1, deadline - started)),
    ]);
    const failures: string[] = [];
    const budgetResult = (): KnowledgeAnswer => ({
      status: "budget_exhausted",
      text: "Anggaran pencarian sumber untuk giliran ini sudah habis. Sebagian informasi belum dapat diverifikasi.",
      sections: [],
      citations: [],
      unanswered: [],
      diagnostics: {
        mode: "federated_multihop",
        stopReason: "call_budget",
        rounds: 0,
        uniqueSpaces: budget.spaces.size,
        retrievalCalls: 0,
        plannerCalls: 0,
        rerankCalls: 0,
        synthesisCalls: 0,
        contextChunks: 0,
        elapsedMs: Date.now() - started,
        rerankFailed: false,
        extractiveFallback: false,
        failures: ["BUDGET_EXHAUSTED"],
        needs: [],
      },
    });
    if (maxRounds <= 0 || maxSpaces <= 0 || budget.callsRemaining <= 0) {
      return budgetResult();
    }
    const descriptors = await this.access.authorizedSpaces(input.institutionId ?? null);
    const requested = new Set(input.knowledgeSpaceIds);
    const readable = descriptors.filter((space) => requested.has(space.id));
    if (readable.length === 0) {
      throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
    }

    const pinnedSpaceIds =
      this.routeSelector?.select({ query: input.query, spaces: readable }) ?? undefined;
    const needs = this.deriveNeeds(input.query, readable, pinnedSpaceIds, maxSpaces);
    if (needs.length === 0) {
      throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
    }

    const descriptorById = new Map(readable.map((space) => [space.id, space]));
    const leases = new Map<string, Lease>();
    const evidence: Evidence[] = [];
    const history: PlanHistoryEntry[] = [];
    const completedTriggers = new Map<string, Set<string>>();
    const queryResults = new Map<
      string,
      Awaited<ReturnType<LightRagClient["retrieve"]>>["chunks"]
    >();
    const acquiredIds = new Set<string>();
    const prerequisiteIds = new Set<string>();
    const visitedSpaces = new Set<string>();
    let retrievalCalls = 0;
    let plannerCalls = 0;
    let rerankCalls = 0;
    let synthesisCalls = 0;
    let rounds = 0;
    let stopReason = "evidence_enough";
    let rerankFailed = false;
    let extractiveFallback = false;

    const addLeases = async (spaceIds: string[]): Promise<void> => {
      const availableSlots = Math.max(0, maxSpaces - (budget.spaces.size - spacesBefore));
      const fresh = mergeUnique(spaceIds)
        .filter((spaceId) => !leases.has(spaceId))
        .slice(0, availableSlots);
      if (fresh.length === 0) return;
      const rows = await this.acquireLeases(fresh, input.correlationId);
      for (const row of rows) {
        acquiredIds.add(row.lease_id);
        budget.spaces.add(row.knowledge_space_id);
      }
      const manifestByGeneration = await this.manifests(rows.map((row) => row.generation_id));
      for (const row of rows) {
        const descriptor = descriptorById.get(row.knowledge_space_id);
        if (!descriptor) {
          // A lease for a space that is not authorized is a scope violation,
          // not a source-selection miss.
          throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
        }
        const manifest = manifestByGeneration.get(row.generation_id) ?? [];
        leases.set(row.knowledge_space_id, {
          leaseId: row.lease_id,
          spaceId: row.knowledge_space_id,
          generationId: row.generation_id,
          workspaceKey: row.workspace_key,
          manifest,
          byDocumentKey: new Map(manifest.map((entry) => [entry.document_key, entry])),
          descriptor,
        });
        visitedSpaces.add(row.knowledge_space_id);
      }
    };

    const leaseIds = () => [...acquiredIds];
    const renewTimer = setInterval(() => {
      void this.renew(leaseIds());
    }, this.config.LIGHTRAG_READ_LEASE_RENEW_MS);
    renewTimer.unref();

    const addEvidence = (
      lease: Lease,
      chunks: Array<{ chunkId: string; documentKey: string; text: string; rank: number }>,
      needIds: string[],
    ): Evidence[] => {
      const created: Evidence[] = [];
      for (const chunk of chunks) {
        const row = this.manifestDocument(lease, chunk.documentKey);
        const existing = evidence.find(
          (item) =>
            item.spaceId === lease.spaceId &&
            item.documentKey === chunk.documentKey &&
            item.chunkId === chunk.chunkId,
        );
        if (existing) {
          for (const needId of needIds) existing.needIds.add(needId);
          continue;
        }
        const item: Evidence = {
          id: `e${String(evidence.length + 1)}`,
          spaceId: lease.spaceId,
          alias: lease.descriptor.alias,
          owner: lease.descriptor.institution,
          needIds: new Set(needIds),
          documentKey: chunk.documentKey,
          chunkId: chunk.chunkId,
          text: chunk.text,
          localRank: chunk.rank,
          row,
          title: row.title,
          sourceUrl: row.source_url,
        };
        evidence.push(item);
        created.push(item);
      }
      return created;
    };

    const retrieveForTargets = async (
      needIds: string[],
      spaceIds: string[],
      query: string,
      kind: Extract<RetrievalTrace, { stage: "retrieve" }>["kind"],
      triggerIds: string[] = [],
      accept?: (row: ManifestRow, text: string) => boolean,
    ): Promise<number> => {
      const targets = spaceIds
        .map((spaceId) => leases.get(spaceId) ?? null)
        .filter((lease): lease is Lease => lease !== null);
      const targetSpaceIds = new Set(targets.map((lease) => lease.spaceId));
      const targetAliases = new Set(targets.map((lease) => lease.descriptor.alias));
      // A search for one need can also answer another open need that points at
      // the same source or at the prerequisite this search resolves.
      const targetNeeds = needs.filter(
        (need) =>
          needIds.includes(need.id) ||
          [...need.targets].some((spaceId) => targetSpaceIds.has(spaceId)) ||
          need.missing.some((alias) => targetAliases.has(alias)),
      );
      if (targets.length === 0 || targetNeeds.length === 0) return 0;
      for (const need of targetNeeds) {
        for (const lease of targets) {
          history.push({ needId: need.id, target: lease.descriptor.alias, query });
        }
      }
      let added = 0;
      const results = await this.mapLimit(
        targets,
        this.config.KNOWLEDGE_RETRIEVAL_CONCURRENCY,
        async (lease) => {
          input.signal.throwIfAborted();
          const key = JSON.stringify([
            lease.spaceId,
            lease.generationId,
            normalizeQuery(query) || query.toLowerCase(),
          ]);
          const cached =
            (budget.cache.get(key) as
              Awaited<ReturnType<LightRagClient["retrieve"]>>["chunks"] | undefined) ??
            queryResults.get(key);
          if (cached) return { lease, chunks: cached, remainingBefore: null };
          const call: { remainingBefore?: number } = {};
          try {
            const response = await this.withAiPlane(retrievalSignal, () => {
              if (budget.callsRemaining <= 0 || retrievalCalls >= this.config.KNOWLEDGE_MAX_CALLS) {
                return Promise.resolve(null);
              }
              call.remainingBefore = budget.callsRemaining;
              budget.callsRemaining -= 1;
              retrievalCalls += 1;
              return this.client.retrieve({
                workspaceKey: lease.workspaceKey,
                query,
                limit: this.config.KNOWLEDGE_RETRIEVE_TOP_K,
                correlationId: input.correlationId,
                signal: retrievalSignal,
              });
            });
            if (!response) return null;
            const unknown = response.chunks.find(
              (chunk) => !lease.byDocumentKey.has(chunk.documentKey),
            );
            if (unknown) throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
            queryResults.set(key, response.chunks);
            budget.cache.set(key, response.chunks);
            return {
              lease,
              chunks: response.chunks,
              remainingBefore: call.remainingBefore ?? null,
            };
          } catch (error) {
            input.signal.throwIfAborted();
            if (error instanceof KnowledgeRetrievalError) throw error;
            failures.push(retrievalSignal.aborted ? "RETRIEVAL_TIMEOUT" : "RETRIEVAL_FAILED");
            if (call.remainingBefore !== undefined)
              input.observe?.({
                stage: "retrieve",
                round: rounds,
                target: lease.descriptor.alias,
                needIds,
                triggerIds,
                kind,
                fingerprint: createHash("sha256").update(query).digest("hex"),
                remainingBefore: call.remainingBefore,
                remainingAfter: call.remainingBefore - 1,
                sources: [],
              });
            return null;
          }
        },
      );
      for (const result of results) {
        if (!result) continue;
        const created = addEvidence(
          result.lease,
          result.chunks.filter((chunk) =>
            accept
              ? accept(this.manifestDocument(result.lease, chunk.documentKey), chunk.text)
              : !(
                  /\breguler\b/i.test(query) &&
                  /\bkhusus\b/i.test(chunk.text) &&
                  !/\breguler\b/i.test(chunk.text)
                ),
          ),
          kind === "direct" ? needIds : targetNeeds.map((need) => need.id),
        );
        added += created.length;
        if (result.remainingBefore !== null)
          input.observe?.({
            stage: "retrieve",
            round: rounds,
            target: result.lease.descriptor.alias,
            needIds,
            triggerIds,
            kind,
            fingerprint: createHash("sha256").update(query).digest("hex"),
            remainingBefore: result.remainingBefore,
            remainingAfter: result.remainingBefore - 1,
            sources: result.chunks.map((chunk) => ({
              evidenceId:
                evidence.find(
                  (item) =>
                    item.spaceId === result.lease.spaceId &&
                    item.chunkId === chunk.chunkId &&
                    item.documentKey === chunk.documentKey,
                )?.id ?? "",
              sourceId: this.manifestDocument(result.lease, chunk.documentKey).source_id,
            })),
          });
      }
      return added;
    };

    const directJobs = () => {
      const jobs = new Map<
        string,
        { key: string; trigger: Evidence; space: KnowledgeSpaceDescriptor; needs: Need[] }
      >();
      for (const need of needs) need.missing = [];
      for (const trigger of evidence) {
        const channel = CHANNEL.test(trigger.text);
        const terms = channel ? acquisitionTerms(trigger.text) : [];
        const linked = needs.filter((need) => {
          if (!trigger.needIds.has(need.id)) return false;
          if (channel)
            return referencesAcquisition(need) && need.status !== "answered" && terms.length > 0;
          return (
            !need.acquisition &&
            needs.some((entry) => trigger.needIds.has(entry.id) && entry.status !== "answered")
          );
        });
        if (linked.length === 0) continue;
        for (const space of this.referencedSpaces(
          trigger.text,
          readable,
          trigger.spaceId,
          channel,
        )) {
          const key = JSON.stringify([trigger.id, space.id]);
          const completed = completedTriggers.get(key);
          const pending = linked.filter((need) => !completed?.has(need.id));
          if (pending.length === 0) continue;
          for (const need of pending) {
            if (channel) need.acquisition ??= { source: trigger.id, terms };
            need.missing = mergeUnique([...need.missing, space.alias]);
          }
          jobs.set(key, { key, trigger, space, needs: pending });
        }
      }
      return [...jobs.values()];
    };

    try {
      rounds = 1;
      const initialIds = mergeUnique(needs.flatMap((need) => [...need.targets]));
      await addLeases(initialIds.slice(0, maxSpaces));
      const spaceNeeds = new Map<string, string[]>();
      for (const need of needs) {
        for (const spaceId of need.targets) {
          if (!leases.has(spaceId)) continue;
          const list = spaceNeeds.get(spaceId) ?? [];
          list.push(need.id);
          spaceNeeds.set(spaceId, list);
        }
      }
      const initial = [...spaceNeeds].map(([spaceId, needIds]) => {
        const descriptor = descriptorById.get(spaceId);
        if (!descriptor) throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
        const localNeeds = needs.filter((need) => needIds.includes(need.id));
        const query = localNeeds
          .map((need) => need.text)
          .join(". ")
          .slice(0, 600);
        const title = this.bestTitle(descriptor, query);
        return {
          spaceId,
          needIds,
          localNeeds,
          query,
          titles: mergeUnique(
            [title, ...(descriptor.titles ?? [])].filter((value): value is string =>
              Boolean(value),
            ),
          ),
          accept: (row: ManifestRow, text: string) => {
            if (
              /\breguler\b/i.test(query) &&
              /\bkhusus\b/i.test(text) &&
              !/\breguler\b/i.test(text)
            ) {
              return false;
            }
            return (
              !title ||
              row.title === title ||
              !descriptor.titles?.includes(row.title) ||
              localNeeds.some((need) => this.bestTitle(descriptor, need.text) === row.title)
            );
          },
        };
      });
      await this.mapLimit(initial, this.config.KNOWLEDGE_RETRIEVAL_CONCURRENCY, async (job) => {
        await retrieveForTargets(job.needIds, [job.spaceId], job.query, "initial", [], job.accept);
      });
      for (let variant = 0; variant < 3; variant += 1) {
        for (const job of initial) {
          const title = job.titles[variant];
          if (
            !title ||
            budget.callsRemaining <= 0 ||
            retrievalCalls >= this.config.KNOWLEDGE_MAX_CALLS
          )
            continue;
          const localEvidence = evidence.filter((item) => item.spaceId === job.spaceId);
          const linked = localEvidence.some(
            (item) => this.referencedSpaces(item.text, readable, item.spaceId, false).length > 0,
          );
          if (job.localNeeds.every((need) => supportsNeed(need, localEvidence)) || linked) continue;
          await retrieveForTargets(
            job.needIds,
            [job.spaceId],
            `${title} ${job.query}`.slice(0, 600),
            "initial_title",
            [],
            job.accept,
          );
        }
      }
      this.updateNeedStatuses(needs, evidence);

      while (needs.some((need) => need.status !== "answered") && rounds < maxRounds) {
        // Evidence that explicitly names another readable institution is a
        // deterministic prerequisite. Fetch it directly before asking the
        // model planner, so a clear cross-institution link never depends on
        // model phrasing.
        const direct = directJobs();
        if (direct.length > 0) {
          if (
            deadline - Date.now() - reserve <
            Math.max(5_000, Math.min(20_000, Date.now() - started))
          ) {
            stopReason = "time_reserve";
            break;
          }
          if (budget.callsRemaining <= 0 || retrievalCalls >= this.config.KNOWLEDGE_MAX_CALLS) {
            stopReason = "call_budget";
            break;
          }
          const available = Math.max(0, maxSpaces - (budget.spaces.size - spacesBefore));
          const newSpaceIds = mergeUnique(direct.map(({ space }) => space.id))
            .filter((id) => !leases.has(id))
            .slice(0, available);
          await addLeases(newSpaceIds);
          const targets = direct.filter(({ space }) => leases.has(space.id));
          if (targets.length === 0) {
            stopReason = "space_budget";
            break;
          }
          rounds += 1;
          // Try each target once before spending calls on alternate queries.
          const work = targets.map((job) => {
            const title = this.bestTitle(job.space, job.trigger.text);
            const focus = job.needs.find((need) => need.acquisition)?.acquisition?.terms;
            const reference =
              job.trigger.text
                .split(/(?<=[.!?])\s+/)
                .find(
                  (sentence) =>
                    this.referencedSpaces(
                      sentence,
                      [job.space],
                      job.trigger.spaceId,
                      Boolean(focus),
                    ).length,
                ) ?? job.trigger.text;
            const alternatives = job.space.titles?.filter((candidate) => candidate !== title) ?? [];
            return {
              ...job,
              focus,
              title,
              queries: mergeUnique(
                [
                  `${title ?? job.space.topic} ${reference}`,
                  `${focus?.join(" ") ?? reference} ${job.space.name} ${job.needs.map((need) => need.text).join(" ")}`,
                  ...alternatives.map((candidate) => `${reference} ${candidate}`),
                ].map((query) => query.slice(0, 600)),
              ).slice(0, 3),
              resolved: false,
            };
          });
          for (let variant = 0; variant < 3; variant += 1) {
            for (const job of work) {
              if (
                job.resolved ||
                !job.queries[variant] ||
                budget.callsRemaining <= 0 ||
                retrievalCalls >= this.config.KNOWLEDGE_MAX_CALLS
              )
                continue;
              const accept = (row: ManifestRow, text: string): boolean => {
                if (job.focus)
                  return (
                    ACTION.test(text) &&
                    hasStem(text.toLowerCase(), job.focus[job.focus.length - 1])
                  );
                if (job.title && row.title === job.title) return true;
                if (job.title && job.space.titles?.includes(row.title)) return false;
                return (
                  tokens(row.title).some(
                    (term) =>
                      term.length >= 5 &&
                      hasStem(job.trigger.text.toLowerCase(), term) &&
                      hasStem(text.toLowerCase(), term),
                  ) ||
                  (ATTACHMENT.test(text) && job.needs.some((need) => ATTACHMENT.test(need.text)))
                );
              };
              await retrieveForTargets(
                job.needs.map((need) => need.id),
                [job.space.id],
                job.queries[variant],
                "direct",
                [job.trigger.id],
                accept,
              );
              const found = evidence.filter(
                (item) =>
                  item.spaceId === job.space.id &&
                  job.needs.some((need) => item.needIds.has(need.id)) &&
                  accept(item.row, item.text),
              );
              const attachment = job.needs.some((need) => ATTACHMENT.test(need.text));
              job.resolved =
                found.length > 0 &&
                (!attachment || found.some((item) => ATTACHMENT.test(item.text)));
              if (job.resolved) {
                prerequisiteIds.add(job.trigger.id);
                for (const need of job.needs) {
                  need.targets.add(job.space.id);
                  if (
                    !referencesAcquisition(need) &&
                    !ATTACHMENT.test(need.text) &&
                    /\b(?:apa|bagaimana)\b/i.test(need.text) &&
                    !SPECIAL_TERMS.some((term) => need.text.toLowerCase().includes(term))
                  ) {
                    need.resolvedBy = job.trigger.id;
                  }
                }
              }
              if (job.resolved || variant === job.queries.length - 1) {
                completedTriggers.set(
                  job.key,
                  new Set([
                    ...(completedTriggers.get(job.key) ?? []),
                    ...job.needs.map((need) => need.id),
                  ]),
                );
              }
            }
          }
          directJobs();
          this.updateNeedStatuses(needs, evidence);
          if (
            (budget.callsRemaining <= 0 || retrievalCalls >= this.config.KNOWLEDGE_MAX_CALLS) &&
            needs.some((need) => need.status !== "answered")
          ) {
            stopReason = "call_budget";
            break;
          }
          if (work.every((job) => !job.resolved) && !directJobs().length) {
            stopReason = retrievalSignal.aborted
              ? "time_reserve"
              : failures.length > 0
                ? "dependency_failure"
                : "no_progress";
            break;
          }
          continue;
        }
        const remainingMs = deadline - Date.now();
        const observed = Math.max(5_000, Math.min(20_000, Date.now() - started));
        if (remainingMs - reserve < observed) {
          stopReason = "time_reserve";
          break;
        }
        if (budget.callsRemaining <= 0 || retrievalCalls >= this.config.KNOWLEDGE_MAX_CALLS) {
          stopReason = "call_budget";
          break;
        }
        const open = needs.filter((need) => need.status !== "answered");
        const targets = readable;
        if (targets.length === 0) {
          stopReason = "no_target";
          break;
        }
        let plan;
        plannerCalls += 1;
        try {
          plan = await this.withAiPlane(retrievalSignal, () =>
            this.client.plan({
              request: {
                question: input.query,
                needs: open.map((need) => ({
                  id: need.id,
                  text: need.text,
                  status: need.status === "clarify" ? "clarify" : need.status,
                })),
                targets: targets.map((space) => ({
                  alias: space.alias,
                  name: space.name,
                  institution: space.institution,
                  topic: space.topic,
                })),
                evidence: evidence.slice(0, 60).map((item): PlanEvidence => ({
                  id: item.id,
                  needId: [...item.needIds][0] ?? open[0].id,
                  target: item.alias,
                  title: item.title,
                  text: item.text,
                })),
                history,
                budget: {
                  remainingRounds: Math.max(0, maxRounds - rounds),
                  remainingCalls: Math.max(0, budget.callsRemaining),
                  remainingMs: Math.max(0, remainingMs - reserve),
                },
              },
              correlationId: input.correlationId,
              signal: retrievalSignal,
            }),
          );
        } catch (error) {
          if (error instanceof KnowledgeRetrievalError) throw error;
          input.signal.throwIfAborted();
          failures.push("PLANNER_UNAVAILABLE");
          stopReason = retrievalSignal.aborted ? "time_reserve" : "planner_unavailable";
          break;
        }
        if (plan.action !== "search" || plan.searches.length === 0) {
          stopReason = plan.action === "clarify" ? "clarify" : "planner_finish";
          break;
        }

        const aliasToSpace = new Map(readable.map((space) => [space.alias, space]));
        const proposals = plan.searches.filter((proposal) => {
          const space = aliasToSpace.get(proposal.target);
          const need = needs.find((entry) => entry.id === proposal.needId);
          const query = normalizeQuery(proposal.query);
          const trigger = proposal.basedOnEvidenceIds.every((id) =>
            evidence.some((item) => item.id === id),
          );
          const duplicate = history.some(
            (entry) =>
              entry.needId === proposal.needId &&
              entry.target === proposal.target &&
              (normalizeQuery(entry.query) === query || normalizeQuery(need?.text ?? "") === query),
          );
          return (
            Boolean(space && need) && trigger && !duplicate && !UNSAFE_PROPOSAL.test(proposal.query)
          );
        });
        if (proposals.length === 0) {
          stopReason = "no_valid_proposal";
          break;
        }
        const proposedSpaceIds = proposals.flatMap((proposal) => {
          const space = aliasToSpace.get(proposal.target);
          return space ? [space.id] : [];
        });
        const allowed = await this.access.authorize(
          [...new Set(proposedSpaceIds)],
          input.institutionId ?? null,
        );
        const addedSpaceIds = [...allowed]
          .filter((spaceId) => !leases.has(spaceId))
          .slice(0, Math.max(0, maxSpaces - (budget.spaces.size - spacesBefore)));
        if (addedSpaceIds.length > 0) await addLeases(addedSpaceIds);

        const before = evidence.length;
        rounds += 1;
        let progressed = false;
        for (const proposal of proposals.slice(0, 6)) {
          const space = aliasToSpace.get(proposal.target);
          if (!space || !allowed.has(space.id) || !leases.has(space.id)) continue;
          const need = needs.find((entry) => entry.id === proposal.needId);
          if (!need) continue;
          const added = await retrieveForTargets(
            [need.id],
            [space.id],
            proposal.query,
            "plan",
            proposal.basedOnEvidenceIds,
          );
          if (added > 0) {
            progressed = true;
            need.targets.add(space.id);
            need.status = "partial";
          }
        }
        this.updateNeedStatuses(needs, evidence);
        if (!progressed || evidence.length === before) {
          stopReason = "no_progress";
          break;
        }
        // New evidence may reveal the next prerequisite; the next planner
        // round decides with the updated open-need list.
      }
      if (
        stopReason === "evidence_enough" &&
        rounds >= maxRounds &&
        needs.some((n) => n.status !== "answered")
      ) {
        stopReason = "round_budget";
      }

      const stillAllowed = await this.access.authorize(
        [...new Set(leases.keys())],
        input.institutionId ?? null,
      );
      if (stillAllowed.size !== leases.size) {
        throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
      }

      if (evidence.length === 0) {
        if (failures.length > 0) {
          throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
        }
        throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
      }

      if (
        !needs.some(
          (need) =>
            need.status === "answered" ||
            need.status === "partial" ||
            need.status === "conflicting",
        )
      ) {
        // Evidence exists but does not answer any need (for example, a
        // similar-sounding archive rule that does not contain the requested
        // secret). Abstain instead of manufacturing a cited answer.
        this.logger.warn(
          JSON.stringify({
            event: "knowledge_abstain",
            round: rounds,
            spaces: visitedSpaces.size,
            evidence: evidence.length,
            needs: needs.map((need) => ({
              id: need.id,
              status: need.status,
              evidence: need.evidenceIds.length,
            })),
          }),
        );
        throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
      }

      const observeEvidence = (stage: "reranked" | "context" | "cited", items: Evidence[]) => {
        input.observe?.({
          stage,
          sources: items.map((item) => ({ evidenceId: item.id, sourceId: item.row.source_id })),
        });
      };
      const selected = await this.selectEvidence(needs, evidence, {
        mandatory: evidence.filter((item) => prerequisiteIds.has(item.id)),
        onRanked: (items) => {
          observeEvidence("reranked", items);
        },
        onRerank: () => {
          rerankCalls += 1;
        },
        onFailure: () => {
          rerankFailed = true;
        },
        signal: synthesisSignal,
        correlationId: input.correlationId,
      });
      const context = selected;
      observeEvidence("context", context);
      if (context.length === 0) {
        throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
      }
      for (const need of needs) {
        if (
          need.status === "answered" &&
          !supportsNeed(
            need,
            context.filter((item) => item.needIds.has(need.id)),
          )
        ) {
          need.status = "partial";
          if (stopReason === "evidence_enough") stopReason = "context_budget";
        }
      }
      const unresolved = needs
        .filter((need) => need.status !== "answered")
        .map((need) => `${need.text} (${need.status})`);

      let synthesis;
      let lastSynthesisError: unknown = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        if (attempt > 1) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        synthesisCalls += 1;
        try {
          synthesis = await this.withAiPlane(synthesisSignal, () =>
            this.client.synthesize({
              request: {
                question: input.query,
                needs: needs.map((need) => ({
                  id: need.id,
                  text: need.text,
                  status: need.status,
                })),
                evidence: context.map((item) => ({
                  id: item.id,
                  needIds: [...item.needIds],
                  owner: item.owner,
                  title: item.title,
                  text: item.text,
                })),
                unresolved,
              },
              correlationId: input.correlationId,
              signal: synthesisSignal,
            }),
          );
          break;
        } catch (error) {
          input.signal.throwIfAborted();
          lastSynthesisError = error;
          if (error instanceof LightRagError && error.code === "SCOPE_VIOLATION") {
            throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
          }
          // A malformed model JSON object is retried once; the evidence set and
          // citation validation stay identical.
          if (synthesisSignal.aborted) break;
          if (attempt === 2) {
            this.logger.warn(
              `Knowledge synthesis failed after retry: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      }
      if (!synthesis) {
        this.logger.warn(
          `Knowledge synthesis unavailable; using grounded extractive fallback: ${
            lastSynthesisError instanceof Error
              ? lastSynthesisError.message
              : String(lastSynthesisError)
          }`,
        );
        synthesis = this.fallbackSynthesis(needs, context, unresolved, failures);
        extractiveFallback = true;
      }

      // A structured claim list is not proof of coverage: the model can put a
      // supported fact into `limitations` without a citation. Complete every
      // answered need with one direct quote from its selected evidence so a
      // supported prerequisite never disappears from the cited answer.
      const citedEvidenceIds = new Set(
        synthesis.sections.flatMap((section) =>
          section.claims.flatMap((claim) => claim.evidenceIds),
        ),
      );
      const citedSources = new Set(
        context.filter((item) => citedEvidenceIds.has(item.id)).map((item) => item.row.source_id),
      );
      const required = [
        ...context.filter((item) => prerequisiteIds.has(item.id)),
        ...needs.flatMap((need) => {
          if (need.status !== "answered") return [];
          const supporting = context.filter(
            (item) => item.needIds.has(need.id) && supportsNeed(need, [item]),
          );
          if (supporting.some((item) => citedEvidenceIds.has(item.id))) return [];
          return supporting.slice(0, 1);
        }),
      ];
      const extraClaims: SynthesisClaim[] = [];
      for (const item of required) {
        if (citedSources.has(item.row.source_id)) continue;
        const quote = item.text
          .split(/(?<=[.!?])\s+/)
          .slice(0, 3)
          .join(" ")
          .slice(0, 600);
        if (!quote) continue;
        citedSources.add(item.row.source_id);
        extraClaims.push({ text: quote, evidenceIds: [item.id] });
      }
      if (extraClaims.length > 0) {
        synthesis.sections.push({ heading: "Bukti pendukung", claims: extraClaims });
      }

      const contextById = new Map(context.map((item) => [item.id, item]));
      const numbering = new Map<string, { referenceId: string; citation: KnowledgeCitation }>();
      const cited = new Set<Evidence>();
      const used: KnowledgeCitation[] = [];
      const claimParts: string[] = [];
      const answerSections: KnowledgeAnswerSection[] = [];
      const citationsFor = (claim: SynthesisClaim): KnowledgeCitation[] => {
        const result: KnowledgeCitation[] = [];
        for (const evidenceId of claim.evidenceIds) {
          const item = contextById.get(evidenceId);
          if (!item) throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
          cited.add(item);
          const key = `${item.row.source_id}:${item.row.revision_id}`;
          let entry = numbering.get(key);
          if (!entry) {
            const referenceId = String(numbering.size + 1);
            const citation = this.citation(item.row, referenceId);
            entry = { referenceId, citation };
            numbering.set(key, entry);
            used.push(citation);
          }
          result.push(entry.citation);
        }
        return result.filter(
          (citation, index, all) =>
            all.findIndex(
              (candidate) =>
                candidate.sourceId === citation.sourceId &&
                candidate.referenceId === citation.referenceId,
            ) === index,
        );
      };
      const markerFor = (claim: SynthesisClaim): string =>
        mergeUnique(citationsFor(claim).map((citation) => citation.referenceId ?? ""))
          .filter(Boolean)
          .map((number) => `[${number}]`)
          .join("");
      for (const section of synthesis.sections) {
        const claims = section.claims.map((claim) => ({
          text: claim.text,
          evidenceIds: claim.evidenceIds,
          citations: citationsFor(claim),
        }));
        const claimText = claims.map((claim) => `${claim.text} ${markerFor(claim)}`).join(" ");
        claimParts.push(section.heading ? `**${section.heading}**\n${claimText}` : claimText);
        answerSections.push({ heading: section.heading, claims });
      }
      const limitations =
        unresolved.length === 0
          ? []
          : synthesis.limitations.length > 0
            ? mergeUnique(synthesis.limitations)
            : needs
                .filter((need) => need.status !== "answered")
                .map((need) => `Informasi yang belum terverifikasi: ${need.text}.`);
      if (limitations.length > 0) {
        claimParts.push(`Catatan keterbatasan: ${limitations.join(" ")}`);
      }
      const text = cleanAnswer(claimParts.join("\n\n"));
      if (text.trim().length === 0 || used.length === 0) {
        throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
      }

      // Validation happens before any output. Final text is intentionally not
      // streamed from this service; the agent selects and the runtime assembles.
      input.signal.throwIfAborted();
      const finalAllowed = await this.access.authorize(
        [...leases.keys()],
        input.institutionId ?? null,
      );
      if (finalAllowed.size !== leases.size)
        throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
      input.signal.throwIfAborted();
      observeEvidence("cited", [...cited]);
      const answeredNeeds = needs.filter((need) => need.status === "answered").length;
      const status: KnowledgeAnswerStatus =
        answeredNeeds === 0
          ? stopReason === "call_budget" ||
            stopReason === "round_budget" ||
            stopReason === "time_reserve"
            ? "budget_exhausted"
            : "partial"
          : unresolved.length === 0
            ? "answered"
            : "partial";

      return {
        status,
        text,
        sections: answerSections,
        citations: used,
        unanswered: unresolved,
        diagnostics: {
          mode: "federated_multihop",
          stopReason,
          rounds,
          uniqueSpaces: visitedSpaces.size,
          retrievalCalls,
          plannerCalls,
          rerankCalls,
          synthesisCalls,
          contextChunks: context.length,
          elapsedMs: Date.now() - started,
          rerankFailed,
          extractiveFallback,
          failures,
          needs: needs.map((need) => ({
            id: need.id,
            text: need.text,
            status: need.status,
            evidence: need.evidenceIds.length,
          })),
        },
      };
    } finally {
      clearInterval(renewTimer);
      budget.roundsRemaining = Math.max(0, budget.roundsRemaining - rounds);
      await this.release(leaseIds());
    }
  }

  /**
   * Last-resort grounded answer when the model cannot return valid structured
   * JSON. It never invents facts: every claim is a direct quote from one
   * selected evidence item and keeps that item's citation.
   */
  private fallbackSynthesis(
    needs: Need[],
    context: Evidence[],
    unresolved: string[],
    failures: string[],
  ): SynthesizeResponse {
    const sections: SynthesizeResponse["sections"] = [];
    for (const need of needs) {
      const item = context.find((entry) => entry.needIds.has(need.id));
      if (!item) continue;
      const quote = item.text
        .split(/(?<=[.!?])\s+/)
        .slice(0, 2)
        .join(" ")
        .slice(0, 600);
      if (!quote) continue;
      sections.push({
        heading: need.text.slice(0, 120),
        claims: [{ text: quote, evidenceIds: [item.id] }],
      });
    }
    if (sections.length === 0 && context[0]) {
      sections.push({
        heading: "Ringkasan sumber",
        claims: [{ text: context[0].text.slice(0, 600), evidenceIds: [context[0].id] }],
      });
    }
    return {
      apiVersion: "1",
      sections,
      limitations: [
        ...unresolved,
        "Jawaban disusun dari kutipan bukti karena sintesis model tidak tersedia.",
        ...failures,
      ].slice(0, 8),
    };
  }

  private deriveNeeds(
    query: string,
    spaces: KnowledgeSpaceDescriptor[],
    routeSpaceIds?: string[],
    maxSpaces = this.config.KNOWLEDGE_MAX_SPACES,
  ): Need[] {
    const pinned = routeSpaceIds && routeSpaceIds.length > 0;
    const source = pinned ? spaces.filter((space) => routeSpaceIds.includes(space.id)) : spaces;
    const queryClauses = clauses(query);
    const clauseScores = (queryClauses.length > 0 ? queryClauses : [query]).map((clause) =>
      source
        .map((space) => ({ space, score: scoreText(clause, space) }))
        .sort((left, right) => right.score - left.score),
    );
    const bestTargets = new Set(
      clauseScores.flatMap((scores) =>
        scores
          .slice(0, 1)
          .filter(({ score }) => score > 0)
          .map(({ space }) => space.id),
      ),
    );
    const scored = source
      .filter((space) => bestTargets.has(space.id))
      .map((space) => ({ space, score: scoreText(query, space) }))
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score);
    let selected: KnowledgeSpaceDescriptor[];
    if (pinned) {
      selected = source.slice(0, maxSpaces);
    } else {
      if (scored.length === 0) {
        // A pronoun or follow-up question can have zero lexical overlap with
        // every space descriptor. Search the authorized readable spaces
        // within budget so the planner can narrow using retrieved evidence
        // instead of failing with an empty result.
        const fallback = source.slice(0, maxSpaces);
        if (fallback.length === 0) return [];
        const text = query.trim().slice(0, 600);
        if (!normalizeQuery(text)) return [];
        return [
          {
            id: "n1",
            text,
            status: "missing",
            evidenceIds: [],
            missing: [],
            targets: new Set(fallback.map((space) => space.id)),
          },
        ];
      }
      selected = scored.slice(0, maxSpaces).map((entry) => entry.space);
    }

    const needs: Need[] = [];
    const byText = new Map<string, Need>();
    const addNeed = (text: string, targets: string[]): void => {
      const key = normalizeQuery(text);
      if (!key) return;
      const existing = byText.get(key);
      if (existing) {
        for (const target of targets) existing.targets.add(target);
        return;
      }
      const need: Need = {
        id: `n${String(needs.length + 1)}`,
        text,
        status: "missing",
        evidenceIds: [],
        missing: [],
        targets: new Set(targets),
      };
      needs.push(need);
      byText.set(key, need);
    };

    // One need per citizen clause, attached to the best-matching space. This
    // keeps a sub-question such as "berapa biayanya" visible even when the
    // same space answers the document requirement.
    let lastTarget: string | null = null;
    for (const clause of queryClauses.length > 0 ? queryClauses : [query]) {
      const ranked = selected
        .map((space) => ({ space, score: scoreText(clause, space) }))
        .sort((left, right) => right.score - left.score);
      const best = ranked[0];
      // A follow-up clause such as "berapa biayanya" or "apa lampirannya" has
      // no topic words of its own. Keep it open on the previous clause's source
      // so synthesis can state that the detail is not in published evidence.
      const targetId: string = best.score > 0 ? best.space.id : (lastTarget ?? selected[0].id);
      lastTarget = targetId;
      addNeed(clause, [targetId]);
    }
    // A selected space that no clause picked directly still needs a query; the
    // plan expects every initially selected source to serve a need.
    for (const space of selected) {
      if (needs.some((need) => need.targets.has(space.id))) continue;
      addNeed(this.bestClause(queryClauses, query, space), [space.id]);
    }
    return needs;
  }

  private bestTitle(space: KnowledgeSpaceDescriptor, need: string): string | null {
    const needTokens = tokens(need);
    let best: { title: string; score: number } | null = null;
    for (const title of space.titles ?? []) {
      const lower = title.toLowerCase();
      const score = needTokens.filter((token) => hasStem(lower, token)).length;
      if (!best || score > best.score) best = { title, score };
    }
    return best && best.score > 0 ? best.title : null;
  }

  private bestClause(
    queryClauses: string[],
    query: string,
    space: KnowledgeSpaceDescriptor,
  ): string {
    let best = query;
    let bestScore = -1;
    for (const clause of queryClauses.length > 0 ? queryClauses : [query]) {
      const score = scoreText(clause, space);
      if (score > bestScore) {
        best = clause;
        bestScore = score;
      }
    }
    return best.slice(0, 600);
  }

  private referencedSpaces(
    text: string,
    spaces: KnowledgeSpaceDescriptor[],
    currentSpaceId: string,
    acquisition: boolean,
  ): KnowledgeSpaceDescriptor[] {
    const lower = text.toLowerCase();
    return spaces.filter((space) => {
      if (space.id === currentSpaceId) return false;
      const names = new Set(
        [
          space.institution.toLowerCase(),
          space.institution.toLowerCase().replace(/\s+uji$/i, ""),
          space.alias.toLowerCase(),
          space.alias.toLowerCase().replace(/-uji$/i, ""),
        ].filter((name) => name.length >= 4),
      );
      if ([...names].some((name) => lower.includes(name))) return true;
      if (space.alias !== "platform" && lower.includes(space.alias)) return true;
      if (
        space.ownerScope === "platform" &&
        acquisition &&
        /\b(portal|platform|aplikasi)\b/i.test(text)
      ) {
        return true;
      }
      return false;
    });
  }

  private updateNeedStatuses(needs: Need[], evidence: Evidence[]): void {
    for (const need of needs) {
      const supported = evidence.filter((item) => item.needIds.has(need.id));
      need.evidenceIds = supported.map((item) => item.id);
      if (supported.length === 0) {
        need.status = need.missing.length > 0 ? "partial" : "missing";
        continue;
      }
      if (supportsNeed(need, supported)) {
        need.status = "answered";
        continue;
      }
      need.status = need.missing.length > 0 ? "partial" : "missing";
    }
  }

  private async selectEvidence(
    needs: Need[],
    evidence: Evidence[],
    hooks: {
      mandatory: Evidence[];
      onRanked(items: Evidence[]): void;
      onRerank(): void;
      onFailure(): void;
      signal: AbortSignal;
      correlationId: string;
    },
  ): Promise<Evidence[]> {
    const selected: Evidence[] = [];
    const included = new Set<string>();
    const charBudget = this.config.KNOWLEDGE_CONTEXT_CHAR_BUDGET;
    let chars = 0;
    const include = (item: Evidence) => {
      if (
        included.has(item.id) ||
        selected.length >= this.config.KNOWLEDGE_CONTEXT_CHUNKS ||
        chars + item.text.length > charBudget
      )
        return;
      included.add(item.id);
      selected.push(item);
      chars += item.text.length;
    };
    for (const item of hooks.mandatory) include(item);
    const ranked: Evidence[] = [];
    for (const need of needs) {
      const candidates = evidence.filter((item) => item.needIds.has(need.id));
      if (candidates.length === 0) continue;
      let ordered = [...candidates].sort((left, right) => left.localRank - right.localRank);
      if (candidates.length > 1) {
        hooks.onRerank();
        try {
          const response = await this.withAiPlane(hooks.signal, () =>
            this.client.rerank({
              request: {
                need: { id: need.id, text: need.text },
                candidates: candidates.map((item) => ({ id: item.id, text: item.text })),
                topK: Math.min(this.config.KNOWLEDGE_RERANK_TOP_K, candidates.length),
              },
              correlationId: hooks.correlationId,
              signal: hooks.signal,
            }),
          );
          const byId = new Map(candidates.map((item) => [item.id, item]));
          const seen = new Set<string>();
          const reranked: Evidence[] = [];
          for (const result of response.results) {
            const item = byId.get(result.id);
            if (!item || seen.has(result.id)) {
              throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
            }
            seen.add(result.id);
            item.score = result.score;
            item.rerankRank = result.rank;
            reranked.push(item);
          }
          if (reranked.length === 0) throw new Error("RERANK_EMPTY");
          ordered = reranked;
        } catch (error) {
          if (error instanceof KnowledgeRetrievalError) throw error;
          hooks.onFailure();
        }
      }
      hooks.onRanked(ordered);
      const supporting = (item: Evidence) => supportsNeed(need, [item]);
      const best = ordered.find(supporting) ?? candidates.find(supporting);
      if (best) include(best);
      const prerequisite = candidates.find((item) => item.id === need.acquisition?.source);
      if (prerequisite) include(prerequisite);
      ranked.push(...ordered.filter((item) => supporting(item) || need.status === "partial"));
    }
    for (const item of ranked) include(item);
    return selected;
  }

  private async mapLimit<T, R>(
    items: T[],
    limit: number,
    work: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results: R[] = Array.from({ length: items.length });
    let cursor = 0;
    let stopped = false;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (!stopped) {
        const index = cursor;
        cursor += 1;
        if (index >= items.length) return;
        try {
          results[index] = await work(items[index]);
        } catch (error) {
          stopped = true;
          throw error;
        }
      }
    });
    const settled = await Promise.allSettled(workers);
    const failed = settled.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return results;
  }
}
