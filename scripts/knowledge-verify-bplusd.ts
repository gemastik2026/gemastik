#!/usr/bin/env node
/**
 * Test-only B + D verification harness.
 *
 * This boots the production retrieval service directly (real PostgreSQL and
 * real AI Plane adapter) and injects the route selector through a constructor
 * dependency. It never starts the released HTTP endpoint with a route switch.
 *
 * Required environment:
 *   DATABASE_URL_TEST, LIGHTRAG_ADAPTER_URL, LIGHTRAG_SERVICE_TOKEN,
 *   LIGHTRAG_SIGNING_SECRET, LIGHTRAG_WORKSPACE_SECRET, BENCH_FIXTURES
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { KnowledgeAccessService } from "../systems/platform/api/src/knowledge/knowledge-access.service";
import {
  KnowledgeRetrievalService,
  type KnowledgeRouteSelector,
} from "../systems/platform/api/src/knowledge/knowledge-retrieval.service";
import { LightRagClient } from "../systems/platform/api/src/lightrag/lightrag.client";

const required = [
  "DATABASE_URL_TEST",
  "LIGHTRAG_ADAPTER_URL",
  "LIGHTRAG_SERVICE_TOKEN",
  "LIGHTRAG_SIGNING_SECRET",
  "LIGHTRAG_WORKSPACE_SECRET",
  "BENCH_FIXTURES",
];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing ${key}`);
}

const pilot = JSON.parse(
  readFileSync(resolve("docs/quality/benchmark-knowledge-pilot.json"), "utf8"),
);
const fixtures = JSON.parse(readFileSync(resolve(process.env.BENCH_FIXTURES), "utf8"));
const sourceToFixture = new Map(
  Object.values<{ id: string; sourceId?: string }>(fixtures.documents)
    .filter((document) => document.sourceId)
    .map((document) => [document.sourceId, document.id]),
);
const revisionToFixture = new Map(
  Object.values<{ id: string; revisionId?: string }>(fixtures.documents)
    .filter((document) => document.revisionId)
    .map((document) => [document.revisionId, document.id]),
);
const caseById = new Map(pilot.cases.map((testCase: { id: string }) => [testCase.id, testCase]));
const OUT = resolve(
  process.env.BENCH_OUT ??
    "docs/evidence/knowledge/pilot-2026-12-14-bplusd/controlled-diagnostics.json",
);

if (existsSync(OUT)) throw new Error(`Refusing to overwrite ${OUT}`);

const appConfig = {
  LIGHTRAG_ADAPTER_URL: process.env.LIGHTRAG_ADAPTER_URL,
  LIGHTRAG_SERVICE_TOKEN: process.env.LIGHTRAG_SERVICE_TOKEN,
  LIGHTRAG_SIGNING_SECRET: process.env.LIGHTRAG_SIGNING_SECRET,
  LIGHTRAG_WORKSPACE_SECRET: process.env.LIGHTRAG_WORKSPACE_SECRET,
  LIGHTRAG_RESPONSE_INSTRUCTIONS:
    "Jawab ringkas dalam bahasa Indonesia. Jangan sertakan bagian referensi, daftar sumber, atau metadata dokumen; platform menampilkan sitasi secara terpisah.",
  LIGHTRAG_QUERY_TIMEOUT_MS: 120_000,
  LIGHTRAG_LEASE_TTL_SECONDS: 300,
  LIGHTRAG_READ_LEASE_RENEW_MS: 30_000,
  KNOWLEDGE_MAX_ROUNDS: Number(process.env.KNOWLEDGE_MAX_ROUNDS ?? 3),
  KNOWLEDGE_MAX_SPACES: Number(process.env.KNOWLEDGE_MAX_SPACES ?? 5),
  KNOWLEDGE_MAX_CALLS: Number(process.env.KNOWLEDGE_MAX_CALLS ?? 16),
  KNOWLEDGE_RETRIEVAL_CONCURRENCY: Number(process.env.KNOWLEDGE_RETRIEVAL_CONCURRENCY ?? 2),
  KNOWLEDGE_AI_PLANE_CONCURRENCY: Number(process.env.KNOWLEDGE_AI_PLANE_CONCURRENCY ?? 2),
  KNOWLEDGE_RETRIEVE_TOP_K: Number(process.env.KNOWLEDGE_RETRIEVE_TOP_K ?? 10),
  KNOWLEDGE_RERANK_TOP_K: Number(process.env.KNOWLEDGE_RERANK_TOP_K ?? 8),
  KNOWLEDGE_CONTEXT_CHUNKS: Number(process.env.KNOWLEDGE_CONTEXT_CHUNKS ?? 18),
  KNOWLEDGE_CONTEXT_CHAR_BUDGET: Number(process.env.KNOWLEDGE_CONTEXT_CHAR_BUDGET ?? 24_000),
  KNOWLEDGE_DEADLINE_MS: Number(process.env.KNOWLEDGE_DEADLINE_MS ?? 120_000),
  KNOWLEDGE_SYNTHESIS_RESERVE_MS: Number(process.env.KNOWLEDGE_SYNTHESIS_RESERVE_MS ?? 30_000),
};
const configService = { getOrThrow: () => appConfig } as never;

function client() {
  return new LightRagClient({
    baseUrl: process.env.LIGHTRAG_ADAPTER_URL!,
    token: process.env.LIGHTRAG_SERVICE_TOKEN!,
    signingSecret: process.env.LIGHTRAG_SIGNING_SECRET!,
    timeoutMs: 120_000,
  });
}

async function main() {
  const dataSource = new DataSource({
    type: "postgres",
    url: process.env.DATABASE_URL_TEST,
  });
  await dataSource.initialize();
  const access = new KnowledgeAccessService(dataSource);
  const spaces = await access.authorizedSpaces(null);
  const byAlias = new Map(spaces.map((space) => [space.alias, space]));
  const dpmptsp = byAlias.get("dpmptsp-uji") ?? byAlias.get("dpmptsp");
  if (!dpmptsp) throw new Error(`DPMPTSP space not found: ${[...byAlias.keys()].join(",")}`);
  const spaceIds = spaces.map((space) => space.id);

  const selector: KnowledgeRouteSelector = { select: () => [dpmptsp.id] };
  const adaptive = new KnowledgeRetrievalService(
    dataSource as never,
    client() as never,
    access as never,
    configService,
  );
  const controlled = new KnowledgeRetrievalService(
    dataSource as never,
    client() as never,
    access as never,
    configService,
    selector,
  );

  const runs: unknown[] = [];
  async function run(
    label: string,
    caseId: string,
    service: KnowledgeRetrievalService,
    repeat = 1,
  ) {
    const testCase =
      caseId === "FIVE"
        ? {
            query:
              "Saya ingin pindah domisili; mengurus izin reklame reguler; mencari arsip laporan reklame PPID; melacak pengajuan di portal; dan mengurus izin tenaga kesehatan.",
          }
        : (caseById.get(caseId) as { query: string } | undefined);
    if (!testCase) throw new Error(`Unknown case ${caseId}`);
    const started = Date.now();
    const trace: unknown[] = [];
    const answer = await service.answer({
      observe: ({ sources, ...event }) =>
        trace.push({
          ...event,
          sources: sources.map(({ evidenceId, sourceId }) => ({
            evidenceId,
            fixtureId: sourceToFixture.get(sourceId) ?? "UNKNOWN",
          })),
        }),
      knowledgeSpaceIds: spaceIds,
      query: testCase.query,
      correlationId: crypto.randomUUID(),
      institutionId: null,
      signal: new AbortController().signal,
      onToken: () => undefined,
      onCitation: () => undefined,
    });
    const fixtureIds = [
      ...new Set(
        answer.citations.map((citation) => sourceToFixture.get(citation.sourceId) ?? "UNKNOWN"),
      ),
    ];
    const record = {
      label,
      caseId,
      repeat,
      elapsedMs: Date.now() - started,
      fixtureIds,
      citationCount: answer.citations.length,
      citations: answer.citations.map((citation) => ({
        sourceId: sourceToFixture.get(citation.sourceId) ?? "UNKNOWN",
        referenceId: citation.referenceId,
        location: {
          revisionId: revisionToFixture.get(String(citation.location.revisionId)) ?? "UNKNOWN",
        },
      })),
      diagnostics: {
        ...answer.diagnostics,
        needs: answer.diagnostics.needs.map(({ id, status, evidence }) => ({
          id,
          status,
          evidence,
        })),
      },
      trace: trace.sort((left, right) => {
        const order = (event: unknown) =>
          (event as { remainingBefore?: number }).remainingBefore ?? -1;
        return order(right) - order(left);
      }),
      answer: answer.text,
    };
    runs.push(record);
    console.log(
      `${label}/${caseId}/${repeat}: fixtures=${fixtureIds.join(",")} rounds=${answer.diagnostics.rounds} planner=${answer.diagnostics.plannerCalls} spaces=${answer.diagnostics.uniqueSpaces} stop=${answer.diagnostics.stopReason}`,
    );
    return record;
  }

  for (const caseId of ["Q01", "Q02", "Q03"]) {
    await run("simple", caseId, adaptive, 1);
  }
  for (let repeat = 1; repeat <= 3; repeat += 1) await run("five-source", "FIVE", adaptive, repeat);
  for (let repeat = 1; repeat <= 3; repeat += 1) {
    await run("controlled", "Q07", controlled, repeat);
    await run("controlled", "Q08", controlled, repeat);
  }
  for (let repeat = 1; repeat <= 3; repeat += 1) {
    await run("q05", "Q05", adaptive, repeat);
  }

  writeFileSync(
    OUT,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: "federated_multihop",
        config: Object.fromEntries(
          Object.entries(appConfig).filter(([key]) => key.startsWith("KNOWLEDGE_")),
        ),
        spaces: Object.fromEntries(
          spaces.map((space) => [space.alias, { titles: space.titles ?? [] }]),
        ),
        runs,
      },
      null,
      2,
    ),
  );
  await dataSource.destroy();
  console.log(`wrote ${OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
