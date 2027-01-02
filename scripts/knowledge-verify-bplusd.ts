#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { z } from "zod";
import { resolveEvidencePath } from "./lib/evidence.ts";
import { KnowledgeAccessService } from "../systems/platform/api/src/knowledge/knowledge-access.service";
import {
  KnowledgeRetrievalService,
  type KnowledgeRouteSelector,
} from "../systems/platform/api/src/knowledge/knowledge-retrieval.service";
import { LightRagClient } from "../systems/platform/api/src/lightrag/lightrag.client";
import { validateConfig, type AppConfig } from "../systems/platform/api/src/config/configuration";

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

function requiredEnv(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing ${key}`);
  return value;
}

const pilotSchema = z.object({
  cases: z.array(z.object({ id: z.string(), query: z.string() })),
});
const fixtureSchema = z.object({
  documents: z.record(
    z.string(),
    z.object({
      id: z.string(),
      sourceId: z.string().nullable().optional(),
      revisionId: z.string().nullable().optional(),
    }),
  ),
});
const pilot = pilotSchema.parse(
  JSON.parse(
    readFileSync(resolve("scripts/fixtures/knowledge/benchmark-knowledge-pilot.json"), "utf8"),
  ),
);
const fixtures = fixtureSchema.parse(
  JSON.parse(readFileSync(resolve(requiredEnv("BENCH_FIXTURES")), "utf8")),
);
const sourceToFixture = new Map(
  Object.values(fixtures.documents)
    .filter((document) => document.sourceId)
    .map((document) => [document.sourceId, document.id]),
);
const revisionToFixture = new Map(
  Object.values(fixtures.documents)
    .filter((document) => document.revisionId)
    .map((document) => [document.revisionId, document.id]),
);
const caseById = new Map(pilot.cases.map((testCase) => [testCase.id, testCase]));

function outArg(argv: readonly string[]): string | null {
  let value: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--out") {
      value = argv[++index] ?? null;
      if (!value) throw new Error("--out membutuhkan path");
    } else if (key?.startsWith("--out=")) {
      value = key.slice("--out=".length);
      if (!value) throw new Error("--out membutuhkan path");
    }
  }
  return value;
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const outValue = outArg(process.argv.slice(2));
if (!outValue) throw new Error("--out <path di dalam evidence/> wajib diberikan");
const OUT = resolveEvidencePath(ROOT, outValue, "--out");

if (existsSync(OUT)) throw new Error(`Refusing to overwrite ${OUT}`);

const rawConfig = {
  NODE_ENV: "test",
  LIGHTRAG_ADAPTER_URL: requiredEnv("LIGHTRAG_ADAPTER_URL"),
  LIGHTRAG_SERVICE_TOKEN: requiredEnv("LIGHTRAG_SERVICE_TOKEN"),
  LIGHTRAG_SIGNING_SECRET: requiredEnv("LIGHTRAG_SIGNING_SECRET"),
  LIGHTRAG_WORKSPACE_SECRET: requiredEnv("LIGHTRAG_WORKSPACE_SECRET"),
  LIGHTRAG_RESPONSE_INSTRUCTIONS:
    "Jawab ringkas dalam bahasa Indonesia. Jangan sertakan bagian referensi, daftar sumber, atau metadata dokumen; platform menampilkan sitasi secara terpisah.",
  LIGHTRAG_QUERY_TIMEOUT_MS: 120_000,
  LIGHTRAG_LEASE_TTL_SECONDS: 300,
  LIGHTRAG_READ_LEASE_RENEW_MS: 30_000,
  KNOWLEDGE_MAX_ROUNDS: Number(process.env["KNOWLEDGE_MAX_ROUNDS"] ?? 3),
  KNOWLEDGE_MAX_SPACES: Number(process.env["KNOWLEDGE_MAX_SPACES"] ?? 5),
  KNOWLEDGE_MAX_CALLS: Number(process.env["KNOWLEDGE_MAX_CALLS"] ?? 16),
  KNOWLEDGE_RETRIEVAL_CONCURRENCY: Number(process.env["KNOWLEDGE_RETRIEVAL_CONCURRENCY"] ?? 2),
  KNOWLEDGE_AI_PLANE_CONCURRENCY: Number(process.env["KNOWLEDGE_AI_PLANE_CONCURRENCY"] ?? 2),
  KNOWLEDGE_RETRIEVE_TOP_K: Number(process.env["KNOWLEDGE_RETRIEVE_TOP_K"] ?? 10),
  KNOWLEDGE_RERANK_TOP_K: Number(process.env["KNOWLEDGE_RERANK_TOP_K"] ?? 8),
  KNOWLEDGE_CONTEXT_CHUNKS: Number(process.env["KNOWLEDGE_CONTEXT_CHUNKS"] ?? 18),
  KNOWLEDGE_CONTEXT_CHAR_BUDGET: Number(process.env["KNOWLEDGE_CONTEXT_CHAR_BUDGET"] ?? 24_000),
  KNOWLEDGE_DEADLINE_MS: Number(process.env["KNOWLEDGE_DEADLINE_MS"] ?? 120_000),
  KNOWLEDGE_SYNTHESIS_RESERVE_MS: Number(process.env["KNOWLEDGE_SYNTHESIS_RESERVE_MS"] ?? 30_000),
};
const appConfig: AppConfig = validateConfig(rawConfig);
const configService = new ConfigService({ app: appConfig });

function client() {
  return new LightRagClient({
    baseUrl: requiredEnv("LIGHTRAG_ADAPTER_URL"),
    token: requiredEnv("LIGHTRAG_SERVICE_TOKEN"),
    signingSecret: requiredEnv("LIGHTRAG_SIGNING_SECRET"),
    timeoutMs: 120_000,
  });
}

type TraceEvent = Record<string, unknown> & { remainingBefore?: number | undefined };

async function main() {
  const dataSource = new DataSource({
    type: "postgres",
    url: requiredEnv("DATABASE_URL_TEST"),
  });
  await dataSource.initialize();
  const access = new KnowledgeAccessService(dataSource);
  const spaces = await access.authorizedSpaces(null);
  const byAlias = new Map(spaces.map((space) => [space.alias, space]));
  const dpmptsp = byAlias.get("dpmptsp-uji") ?? byAlias.get("dpmptsp");
  if (!dpmptsp) throw new Error(`DPMPTSP space not found: ${[...byAlias.keys()].join(",")}`);
  const spaceIds = spaces.map((space) => space.id);

  const selector: KnowledgeRouteSelector = { select: () => [dpmptsp.id] };
  const adaptive = new KnowledgeRetrievalService(dataSource, client(), access, configService);
  const controlled = new KnowledgeRetrievalService(
    dataSource,
    client(),
    access,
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
        : caseById.get(caseId);
    if (!testCase) throw new Error(`Unknown case ${caseId}`);
    const started = Date.now();
    const trace: TraceEvent[] = [];
    const answer = await service.answer({
      observe: (event) => {
        trace.push({ ...event });
      },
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
          revisionId: revisionToFixture.get(String(citation.location["revisionId"])) ?? "UNKNOWN",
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
      trace: trace.sort(
        (left, right) => (right.remainingBefore ?? -1) - (left.remainingBefore ?? -1),
      ),
      answer: answer.text,
    };
    runs.push(record);
    console.log(
      `${label}/${caseId}/${String(repeat)}: fixtures=${fixtureIds.join(",")} rounds=${String(answer.diagnostics.rounds)} planner=${String(answer.diagnostics.plannerCalls)} spaces=${String(answer.diagnostics.uniqueSpaces)} stop=${answer.diagnostics.stopReason}`,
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

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
