import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadPreviewContract, permissionAllows } from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { createFetchPreviewGitHubApi, flushPreviewOutbox } from "./preview-github.ts";
import type { PreviewGitHubApi } from "./preview-github.ts";
import { pollPreviewGitHub } from "./preview-poller.ts";
import type { PreviewPollerGitHubApi } from "./preview-poller.ts";
import { PreviewQueueStore } from "./preview-queue.ts";
import {
  createFailClosedPreviewRuntime,
  previewHostRequirements,
  type PreviewRuntimeAdapter,
} from "./preview-runtime.ts";
import { PreviewScheduler } from "./preview-scheduler.ts";
import { readMaintenanceState } from "./maintenance-lock.ts";
import { reconcilePreviewPrivateCacheIndexes } from "./preview-cache-retention.ts";
import { isRecord, pathInside, validateCacheRootPolicy } from "./util.ts";

export interface PreviewSupervisorConfig {
  schemaVersion: 1;
  stateRoot: string;
  contractFile: string;
  adapterModule: string | null;
  intervalMs: number;
  cacheRoot?: string | undefined;
}

function fail(message: string): never {
  throw new Error(message);
}

function requireAbsolute(value: unknown, label: string): string {
  if (typeof value !== "string" || !path.isAbsolute(value)) {
    fail(`${label} wajib berupa path absolut`);
  }
  return path.normalize(value);
}

export function validatePreviewSupervisorConfig(input: unknown): PreviewSupervisorConfig {
  if (!isRecord(input)) fail("Konfigurasi supervisor preview wajib berupa objek");
  if (input["schemaVersion"] !== 1) fail("schemaVersion supervisor preview wajib 1");
  const allowed = new Set([
    "schemaVersion",
    "stateRoot",
    "contractFile",
    "adapterModule",
    "intervalMs",
    "cacheRoot",
  ]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key))
      fail(`Konfigurasi supervisor preview memuat field tidak dikenal: ${key}`);
  }
  const intervalMs = input["intervalMs"];
  if (typeof intervalMs !== "number" || !Number.isSafeInteger(intervalMs) || intervalMs < 1000) {
    fail("intervalMs supervisor preview minimal 1000");
  }
  const adapter = input["adapterModule"];
  const rawCacheRoot = input["cacheRoot"];
  const stateRoot = requireAbsolute(input["stateRoot"], "stateRoot");
  const cacheRoot =
    rawCacheRoot === undefined
      ? undefined
      : validateCacheRootPolicy(rawCacheRoot, {
          forbiddenPaths: [
            "/mnt/model-storage/production",
            "/mnt/model-storage/research",
            "/mnt/model-storage/ci-cache",
            "/srv/production",
          ],
        });
  if (
    cacheRoot !== undefined &&
    (cacheRoot === stateRoot ||
      pathInside(stateRoot, cacheRoot) ||
      pathInside(cacheRoot, stateRoot))
  ) {
    fail("cacheRoot supervisor preview tidak boleh bertumpang tindih dengan stateRoot");
  }
  return {
    schemaVersion: 1,
    stateRoot,
    contractFile: requireAbsolute(input["contractFile"], "contractFile"),
    adapterModule:
      adapter === undefined || adapter === null || adapter === ""
        ? null
        : requireAbsolute(adapter, "adapterModule"),
    intervalMs,
    ...(cacheRoot === undefined ? {} : { cacheRoot }),
  };
}

export function loadPreviewSupervisorConfig(file: string): PreviewSupervisorConfig {
  const parsed: unknown = JSON.parse(
    readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, ""),
  );
  return validatePreviewSupervisorConfig(parsed);
}

type RuntimeAdapterFactory = (input: { config: PreviewSupervisorConfig }) => unknown;

function isRuntimeAdapterFactory(value: unknown): value is RuntimeAdapterFactory {
  return typeof value === "function";
}

function isRuntimeAdapter(value: unknown): value is PreviewRuntimeAdapter {
  return (
    isRecord(value) &&
    typeof value["start"] === "function" &&
    typeof value["stop"] === "function" &&
    typeof value["inspect"] === "function"
  );
}

async function loadRuntimeAdapter(config: PreviewSupervisorConfig): Promise<PreviewRuntimeAdapter> {
  if (config.adapterModule === null) {
    return createFailClosedPreviewRuntime("Modul adapter runtime preview belum dikonfigurasi");
  }
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(config.adapterModule).href);
  } catch (error) {
    return createFailClosedPreviewRuntime(
      `Modul adapter preview gagal dimuat: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const factory = isRecord(loaded) ? loaded["createPreviewRuntimeAdapter"] : undefined;
  if (!isRuntimeAdapterFactory(factory)) {
    return createFailClosedPreviewRuntime(
      "Modul adapter preview tidak mengekspor createPreviewRuntimeAdapter",
    );
  }
  try {
    const created: unknown = await Promise.resolve(factory({ config }));
    if (!isRuntimeAdapter(created)) {
      return createFailClosedPreviewRuntime("Adapter runtime preview tidak memenuhi kontrak");
    }
    return created;
  } catch (error) {
    return createFailClosedPreviewRuntime(
      `Pembuatan adapter runtime preview gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export interface PreviewGitHubCredentials {
  appId: number;
  installationId: number;
  privateKey: string;
}

export function resolvePreviewGitHubCredentials(
  env: NodeJS.ProcessEnv,
): PreviewGitHubCredentials | null {
  const envAppId = env["GEMASTIK_PREVIEW_APP_ID"];
  const envInstallationId = env["GEMASTIK_PREVIEW_INSTALLATION_ID"];
  const envPrivateKey = env["GEMASTIK_PREVIEW_APP_PRIVATE_KEY"];
  if (envAppId && envInstallationId && envPrivateKey) {
    const appId = Number.parseInt(envAppId, 10);
    const installationId = Number.parseInt(envInstallationId, 10);
    if (
      !Number.isSafeInteger(appId) ||
      appId <= 0 ||
      !Number.isSafeInteger(installationId) ||
      installationId <= 0
    ) {
      return null;
    }
    return { appId, installationId, privateKey: envPrivateKey };
  }
  const home = env["HOME"] ?? homedir();
  const metadataFile =
    env["GEMASTIK_PREVIEW_APP_FILE"] ??
    path.join(home, ".gemastik", "secrets", "preview", "preview-app.json");
  try {
    const parsed: unknown = JSON.parse(readFileSync(metadataFile, "utf8"));
    if (!isRecord(parsed)) return null;
    const appId = parsed["appId"];
    const installationId = parsed["installationId"];
    const privateKeyPath = parsed["privateKeyPath"];
    if (
      typeof appId !== "number" ||
      !Number.isSafeInteger(appId) ||
      appId <= 0 ||
      typeof installationId !== "number" ||
      !Number.isSafeInteger(installationId) ||
      installationId <= 0 ||
      typeof privateKeyPath !== "string" ||
      !path.isAbsolute(privateKeyPath)
    ) {
      return null;
    }
    const privateKey = readFileSync(privateKeyPath, "utf8");
    if (!privateKey.includes("-----BEGIN ") || !privateKey.includes("PRIVATE KEY-----")) {
      return null;
    }
    return { appId, installationId, privateKey };
  } catch {
    return null;
  }
}

const APP_TOKEN_SCRIPT = realpathSync(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/scripts/github-app-token.ts", import.meta.url),
  ),
);

interface PreviewMintedToken {
  token: string;
  expiresAt: string | null;
}

function mintPreviewInstallationToken(input: {
  appId: number;
  installationId: number;
  privateKey: string;
  repository: string;
  permissions: Record<string, "read" | "write">;
}): PreviewMintedToken {
  const childEnv: NodeJS.ProcessEnv = {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "",
    LANG: "C.UTF-8",
  };
  if (typeof process.env["SystemRoot"] === "string")
    childEnv["SystemRoot"] = process.env["SystemRoot"];
  if (typeof process.env["SYSTEMROOT"] === "string")
    childEnv["SYSTEMROOT"] = process.env["SYSTEMROOT"];
  const result = spawnSync(process.execPath, [APP_TOKEN_SCRIPT, "--mint-stdin"], {
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 256 * 1024,
    env: childEnv,
  });
  if (result.error) throw new Error("Proses pembuatan token GitHub App gagal dijalankan");
  if (result.status !== 0) {
    const detail = typeof result.stderr === "string" ? result.stderr : "";
    if (/HTTP 422/.test(detail)) throw new Error("Pembuatan token gagal dengan status HTTP 422");
    throw new Error("Pembuatan token GitHub App gagal");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    throw new Error("Respons pembuatan token GitHub App tidak valid");
  }
  if (!isRecord(parsed)) throw new Error("Respons pembuatan token GitHub App tidak valid");
  const { token, expiresAt } = parsed;
  if (typeof token !== "string" || token.length === 0 || /\s/.test(token)) {
    throw new Error("Token GitHub App tidak valid");
  }
  return { token, expiresAt: typeof expiresAt === "string" ? expiresAt : null };
}

export function createGitHubTokenProvider(
  env: NodeJS.ProcessEnv,
): (input: { repository: string }) => Promise<string> {
  const credentials = resolvePreviewGitHubCredentials(env);
  if (credentials === null) {
    return () => Promise.reject(new Error("Kredensial GitHub App preview belum dikonfigurasi"));
  }
  const { appId, installationId, privateKey: privateKeyRaw } = credentials;
  const cache = new Map<string, { token: string; expiresAt: number }>();
  return (input) =>
    Promise.resolve().then(() => {
      const cached = cache.get(input.repository);
      if (cached && cached.expiresAt - Date.now() > 60_000) return cached.token;
      const basePermissions = {
        metadata: "read",
        contents: "read",
        actions: "read",
        checks: "read",
        statuses: "read",
        issues: "write",
        deployments: "write",
      } as const;
      let minted: PreviewMintedToken;
      try {
        minted = mintPreviewInstallationToken({
          appId,
          installationId,
          privateKey: privateKeyRaw,
          repository: input.repository,
          permissions: { ...basePermissions, pull_requests: "write" },
        });
      } catch (error) {
        if (!(error instanceof Error) || !/HTTP 422/.test(error.message)) throw error;
        minted = mintPreviewInstallationToken({
          appId,
          installationId,
          privateKey: privateKeyRaw,
          repository: input.repository,
          permissions: { ...basePermissions, pull_requests: "read" },
        });
      }
      const expiresAt =
        minted.expiresAt === null ? Date.now() + 50 * 60 * 1000 : Date.parse(minted.expiresAt);
      cache.set(input.repository, {
        token: minted.token,
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 50 * 60 * 1000,
      });
      return minted.token;
    });
}

function isPollerApi(api: PreviewGitHubApi): api is PreviewPollerGitHubApi {
  const candidate = api as Partial<PreviewPollerGitHubApi>;
  return (
    typeof candidate.listIssueComments === "function" &&
    typeof candidate.listIssueEvents === "function" &&
    typeof candidate.listValidationRuns === "function"
  );
}

export async function runPreviewSupervisor(options: {
  config: PreviewSupervisorConfig;
  env?: NodeJS.ProcessEnv | undefined;
  api?: PreviewGitHubApi | undefined;
  log?: ((line: string) => void) | undefined;
  maxCycles?: number | undefined;
}): Promise<number> {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const contract: PreviewContract = loadPreviewContract(options.config.contractFile);
  const requirements = previewHostRequirements(contract);
  if (requirements["maxConcurrentRuns"] !== 1) {
    throw new Error("Kebijakan host preview wajib maxConcurrentRuns 1");
  }
  const runtime = await loadRuntimeAdapter(options.config);
  let waitingForMaintenance = 0;
  for (;;) {
    const maintenance = readMaintenanceState(options.config.stateRoot, new Date());
    if (!maintenance.active) break;
    waitingForMaintenance += 1;
    log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        event: "supervisor_maintenance",
        phase: maintenance.phase,
        reason: maintenance.reason,
      }),
    );
    if (options.maxCycles !== undefined && waitingForMaintenance >= options.maxCycles) return 0;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, options.config.intervalMs);
    });
  }
  const queue = new PreviewQueueStore({ stateRoot: options.config.stateRoot });
  const api =
    options.api ??
    createFetchPreviewGitHubApi({
      tokenProvider: createGitHubTokenProvider(env),
    });
  const scheduler = new PreviewScheduler({
    queue,
    contract,
    runtime,
    stateRoot: options.config.stateRoot,
    ...(options.config.cacheRoot !== undefined ? { cacheRoot: options.config.cacheRoot } : {}),
    authorizeActor: async (request) => {
      if (!contract.ownerActorIds.includes(request.actorId)) return false;
      const repository = queue.repositoryFullName(request.repositoryId);
      if (!repository) return false;
      const access = await api.getRepositoryPermission(repository, request.actorLogin);
      if (access.userId !== request.actorId) return false;
      const allowed =
        request.requirement === "maintain"
          ? contract.permissions.maintain
          : contract.permissions.manage;
      return permissionAllows(allowed, access.role);
    },
  });
  const reconcilePrivateCache = async (): Promise<void> => {
    if (!options.config.cacheRoot) return;
    try {
      const result = await reconcilePreviewPrivateCacheIndexes({
        cacheRoot: options.config.cacheRoot,
        repositoryId: contract.repositoryId,
        fetchPullRequest: (scope) => api.getPullRequest(contract.repository, scope.pullNumber),
        hasActivePreview: (scope) => {
          const active = queue.getActiveSession();
          return (
            active !== null &&
            active.kind === "preview" &&
            active.repositoryId === scope.repositoryId &&
            active.prNumber === scope.pullNumber
          );
        },
      });
      log(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          event: "supervisor_cache_retention",
          checked: result.checked,
          removedEntryIds: result.removedEntryIds,
          retained: result.retained,
          errors: result.errors,
        }),
      );
    } catch (error) {
      log(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          event: "supervisor_cache_retention_error",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
  try {
    const reconciled = await scheduler.reconcileAfterRestart();
    await reconcilePrivateCache();
    log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        event: "supervisor_start",
        ok: reconciled.ok,
        blocked: reconciled.blocked,
        blockedReason: reconciled.blockedReason,
      }),
    );
    let cycle = 0;
    const pollEvery = Math.max(
      1,
      Math.round(contract.githubPollIntervalMs / options.config.intervalMs),
    );
    const pollOnce = async (): Promise<void> => {
      if (!isPollerApi(api)) return;
      const poll = await pollPreviewGitHub({ contract, queue, api });
      await reconcilePrivateCache();
      log(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          event: "supervisor_poll",
          commentsProcessed: poll.commentsProcessed,
          labelsProcessed: poll.labelsProcessed,
          validationsRecorded: poll.validationsRecorded,
          subscriptionsSynced: poll.subscriptionsSynced,
          errors: poll.errors,
        }),
      );
    };
    for (;;) {
      const maintenanceState = readMaintenanceState(options.config.stateRoot, new Date());
      const tickOutcomePromise = scheduler.tick().then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      let outcome = await Promise.race([
        tickOutcomePromise,
        new Promise<null>((resolve) => {
          setImmediate(() => {
            resolve(null);
          });
        }),
      ]);
      let pendingIntervals = 0;
      while (outcome === null) {
        outcome = await Promise.race([
          tickOutcomePromise,
          new Promise<null>((resolve) => {
            setTimeout(() => {
              resolve(null);
            }, options.config.intervalMs);
          }),
        ]);
        if (outcome === null) {
          pendingIntervals += 1;
          if (!maintenanceState.active) {
            if ((cycle + pendingIntervals) % pollEvery === 0) {
              await pollOnce();
            }
            await flushPreviewOutbox({ queue, contract, api });
          }
        }
      }
      if (!outcome.ok) throw outcome.error;
      const tick = outcome.result;
      if (!maintenanceState.active && cycle % pollEvery === 0) {
        await pollOnce();
      }
      if (!maintenanceState.active) {
        await flushPreviewOutbox({ queue, contract, api });
      }
      log(
        JSON.stringify({
          timestamp: tick.now,
          event: "supervisor_tick",
          active: tick.active?.id ?? null,
          started: tick.started?.id ?? null,
          stopped: tick.stopped?.id ?? null,
          blocked: tick.blocked,
          waitingNightly: tick.waitingNightly,
          queuedPreviews: tick.queuedPreviews,
        }),
      );
      cycle += 1;
      if (options.maxCycles !== undefined && cycle >= options.maxCycles) break;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, options.config.intervalMs);
      });
    }
    return 0;
  } finally {
    queue.close();
  }
}

async function main(): Promise<void> {
  const configFile = process.env["GEMASTIK_PREVIEW_SUPERVISOR_CONFIG"];
  if (!configFile) throw new Error("GEMASTIK_PREVIEW_SUPERVISOR_CONFIG wajib diisi");
  const config = loadPreviewSupervisorConfig(configFile);
  process.exitCode = await runPreviewSupervisor({ config });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[preview-supervisor] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
