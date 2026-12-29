import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  deriveCorrelationId,
  jsonOutput,
  optionalArg,
  parseArgs,
  readJsonFile,
  requireArg,
  requireBoolean,
  requireString,
} from "./lib/contracts.ts";
import { createFinalizerEvidence, verifyFinalizerEvidence } from "./lib/evidence.ts";

function readInventory(file: string): unknown {
  return readJsonFile(file, "manifest inventaris");
}

function main(): void {
  const argv = process.argv.slice(2);
  const firstArg = argv[0];
  const positionalCommand =
    firstArg !== undefined && !firstArg.startsWith("--") ? argv.shift() : undefined;
  const args = parseArgs(argv);
  const command = positionalCommand ?? optionalArg(args, "command") ?? "create";
  if (command === "verify") {
    const jobIdArg = optionalArg(args, "job-id");
    const runnerIdArg = optionalArg(args, "runner-id");
    const cleanupEvidenceFile = optionalArg(args, "cleanup-evidence");
    const stagingEvidenceFile = optionalArg(args, "staging-evidence");
    const secretEnvArg = optionalArg(args, "secret-env");
    const result = verifyFinalizerEvidence({
      evidence: readJsonFile(requireArg(args, "finalizer-evidence"), "bukti finalizer"),
      expected: {
        repository: requireArg(args, "repository"),
        repositoryId: requireArg(args, "repository-id"),
        runId: requireArg(args, "run-id"),
        runAttempt: requireArg(args, "run-attempt"),
        expectedMainSha: requireArg(args, "expected-main-sha"),
        candidateSha: requireArg(args, "candidate-sha"),
        correlationId: requireArg(args, "correlation-id"),
        mode: optionalArg(args, "mode") ?? "warm",
        promotionEnabled: requireBoolean(
          optionalArg(args, "promotion-enabled") ?? "false",
          "promotion_enabled",
        ),
        ...(jobIdArg ? { jobId: jobIdArg } : {}),
        ...(runnerIdArg ? { runnerId: runnerIdArg } : {}),
      },
      cleanupEnvelope: cleanupEvidenceFile
        ? readJsonFile(cleanupEvidenceFile, "bukti cleanup")
        : undefined,
      stageEvidence: stagingEvidenceFile
        ? readJsonFile(stagingEvidenceFile, "bukti staging")
        : undefined,
      secret: secretEnvArg ? requireString(process.env[secretEnvArg], "secret") : undefined,
    });
    jsonOutput(result);
    return;
  }
  if (command !== "create") {
    throw new Error(`Perintah finalizer tidak dikenal: ${command}`);
  }
  const repository = requireArg(args, "repository");
  const repositoryId = requireArg(args, "repository-id");
  const runId = requireArg(args, "run-id");
  const runAttempt = requireArg(args, "run-attempt");
  const correlationId =
    optionalArg(args, "correlation-id") ??
    deriveCorrelationId({ repository, repositoryId, runId, runAttempt });
  const secretEnv = optionalArg(args, "secret-env") ?? "EVIDENCE_HMAC_SECRET";
  const secret = requireString(process.env[secretEnv], secretEnv);
  const cleanupFile = requireArg(args, "cleanup-evidence");
  const stagingFile = requireArg(args, "staging-evidence");
  const inventoryFile = requireArg(args, "inventory");
  const runnerRemovedArg = optionalArg(args, "runner-removed");
  const evidence = createFinalizerEvidence({
    cleanupEnvelope: readJsonFile(cleanupFile, "bukti cleanup"),
    secret,
    repository,
    repositoryId,
    runId,
    runAttempt,
    expectedMainSha: requireArg(args, "expected-main-sha"),
    candidateSha: requireArg(args, "candidate-sha"),
    correlationId,
    mode: optionalArg(args, "mode") ?? "warm",
    promotionEnabled: optionalArg(args, "promotion-enabled") ?? "false",
    jobId: requireArg(args, "job-id"),
    runnerId: requireArg(args, "runner-id"),
    runnerRegistrationRemoved:
      runnerRemovedArg === undefined ? true : requireBoolean(runnerRemovedArg, "runner_removed"),
    stagingEvidence: readJsonFile(stagingFile, "bukti staging"),
    inventory: readInventory(inventoryFile),
  });
  const outputFile = optionalArg(args, "output");
  if (outputFile) writeFileSync(resolve(outputFile), `${JSON.stringify(evidence, null, 2)}\n`);
  appendGithubOutputs(optionalArg(args, "github-output"), {
    finalizer_verified: true,
    run_id: evidence.runId,
    run_attempt: evidence.runAttempt,
    job_id: evidence.jobId,
    runner_id: evidence.runnerId,
    inventory_digest: evidence.inventoryManifest.digest,
    cleanup_evidence_digest: evidence.cleanupEvidenceDigest,
  });
  jsonOutput(evidence);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`[finalizer-evidence] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
