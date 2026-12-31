import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isRecord } from "./util.ts";

export interface PreviewBenchmarkSamples {
  schemaVersion: 1;
  host: string;
  measuredAt: string;
  coldBuildMs: number;
  warmBuildMs: number;
  startupMs: number;
  cleanupMs: number;
  provisionMs: number;
  queueDrainMs: number;
}

export interface PreviewBenchmarkBudgets {
  schemaVersion: 1;
  buildTimeoutMs: number;
  startupTimeoutMs: number;
  cleanupTimeoutMs: number;
  queueDrainTimeoutMs: number;
  provisionJobTimeoutMs: number;
  measured: PreviewBenchmarkSamples;
  margins: {
    buildFactor: number;
    startupFactor: number;
    cleanupFactor: number;
    queueDrainFactor: number;
  };
}

const MINUTE_MS = 60 * 1000;
const MIN_BUILD_TIMEOUT_MS = 15 * MINUTE_MS;
const MIN_STARTUP_TIMEOUT_MS = 5 * MINUTE_MS;
const MIN_CLEANUP_TIMEOUT_MS = 10 * MINUTE_MS;
const MIN_QUEUE_DRAIN_TIMEOUT_MS = 10 * MINUTE_MS;
const PROVISION_MARGIN_MS = 10 * MINUTE_MS;

function positiveMs(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} wajib berupa milidetik positif`);
  }
  if (value > 24 * 60 * MINUTE_MS) throw new Error(`${label} melebihi batas 24 jam`);
  return Math.ceil(value);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} wajib berupa string`);
  }
  return value;
}

export function parsePreviewBenchmarkSamples(input: unknown): PreviewBenchmarkSamples {
  if (!isRecord(input)) throw new Error("Sampel benchmark preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) throw new Error("schemaVersion benchmark preview wajib 1");
  const measuredAt = requireString(input["measuredAt"], "measuredAt");
  if (Number.isNaN(Date.parse(measuredAt))) throw new Error("measuredAt tidak valid");
  return {
    schemaVersion: 1,
    host: requireString(input["host"], "host"),
    measuredAt,
    coldBuildMs: positiveMs(input["coldBuildMs"], "coldBuildMs"),
    warmBuildMs: positiveMs(input["warmBuildMs"], "warmBuildMs"),
    startupMs: positiveMs(input["startupMs"], "startupMs"),
    cleanupMs: positiveMs(input["cleanupMs"], "cleanupMs"),
    provisionMs: positiveMs(input["provisionMs"], "provisionMs"),
    queueDrainMs: positiveMs(input["queueDrainMs"], "queueDrainMs"),
  };
}

export function computePreviewBenchmarkBudgets(
  samplesInput: PreviewBenchmarkSamples,
): PreviewBenchmarkBudgets {
  const samples = parsePreviewBenchmarkSamples(samplesInput);
  const buildTimeoutMs = Math.ceil(
    Math.max(samples.coldBuildMs * 1.5, samples.warmBuildMs * 2, MIN_BUILD_TIMEOUT_MS),
  );
  const startupTimeoutMs = Math.ceil(
    Math.max(samples.startupMs * 2, samples.provisionMs, MIN_STARTUP_TIMEOUT_MS),
  );
  const cleanupTimeoutMs = Math.ceil(Math.max(samples.cleanupMs * 3, MIN_CLEANUP_TIMEOUT_MS));
  const queueDrainTimeoutMs = Math.ceil(
    Math.max(samples.queueDrainMs * 2, MIN_QUEUE_DRAIN_TIMEOUT_MS),
  );
  const provisionJobTimeoutMs =
    queueDrainTimeoutMs +
    cleanupTimeoutMs +
    buildTimeoutMs +
    startupTimeoutMs +
    PROVISION_MARGIN_MS;
  return {
    schemaVersion: 1,
    buildTimeoutMs,
    startupTimeoutMs,
    cleanupTimeoutMs,
    queueDrainTimeoutMs,
    provisionJobTimeoutMs,
    measured: samples,
    margins: {
      buildFactor: 1.5,
      startupFactor: 2,
      cleanupFactor: 3,
      queueDrainFactor: 2,
    },
  };
}

export function renderPreviewBenchmarkReport(
  budgets: PreviewBenchmarkBudgets,
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: "pr-preview-benchmark",
    measured: budgets.measured,
    recommendedBudgets: {
      previewContract: {
        buildTimeoutMs: budgets.buildTimeoutMs,
        startupTimeoutMs: budgets.startupTimeoutMs,
        cleanupTimeoutMs: budgets.cleanupTimeoutMs,
      },
      workflowProvisionJob: {
        queueDrainTimeoutMs: budgets.queueDrainTimeoutMs,
        timeoutMinutes: Math.ceil(budgets.provisionJobTimeoutMs / MINUTE_MS),
      },
      launcher: {
        readinessTimeoutMs: budgets.buildTimeoutMs,
        processStopGraceMs: 30_000,
        probeIntervalMs: 5_000,
      },
    },
    margins: budgets.margins,
  };
}

async function readStdin(request: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    total += buffer.byteLength;
    if (total > 1024 * 1024) throw new Error("Masukan benchmark melebihi 1 MiB");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const inputPath = process.argv[2];
  if (inputPath !== undefined && !path.isAbsolute(inputPath)) {
    throw new Error("Path sampel benchmark wajib absolut");
  }
  const text =
    inputPath === undefined
      ? await readStdin(process.stdin)
      : await import("node:fs").then((fs) => fs.readFileSync(inputPath, "utf8"));
  const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  const budgets = computePreviewBenchmarkBudgets(parsePreviewBenchmarkSamples(parsed));
  process.stdout.write(JSON.stringify(renderPreviewBenchmarkReport(budgets), null, 2) + "\n");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-benchmark] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
