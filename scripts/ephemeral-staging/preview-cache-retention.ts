import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { inspectOciBuildCache, openOciBuildCache } from "./oci-build-cache.ts";
import type { OciCacheScope } from "./oci-build-cache.ts";
import { isRecord, validateCacheRootPolicy } from "./util.ts";

export type PreviewPullRequestState = "open" | "closed" | "merged" | "unknown";

export interface PreviewPrivateCacheScope {
  repositoryId: number;
  pullNumber: number;
}

export interface PreviewPrivateCacheCleanupResult {
  checked: number;
  removedEntryIds: string[];
  retained: Array<{ repositoryId: number; pullNumber: number; reason: string }>;
  errors: Array<{ repositoryId: number; pullNumber: number; error: string }>;
}

function requireAbsolute(value: unknown, _label: string): string {
  return validateCacheRootPolicy(value);
}

export function listPreviewPrivateScopes(cacheRootInput: string): PreviewPrivateCacheScope[] {
  const cacheRoot = requireAbsolute(cacheRootInput, "cacheRoot");
  const snapshot = inspectOciBuildCache(cacheRoot);
  if (snapshot.catalog === null) return [];
  const scopes = new Map<string, PreviewPrivateCacheScope>();
  for (const entry of snapshot.catalog.entries) {
    if (entry.scope.kind !== "private") continue;
    const key = `${String(entry.scope.repositoryId)}:${String(entry.scope.pullNumber)}`;
    scopes.set(key, {
      repositoryId: entry.scope.repositoryId,
      pullNumber: entry.scope.pullNumber,
    });
  }
  for (const drop of snapshot.catalog.pendingPrivateDrops) {
    const key = `${String(drop.repositoryId)}:${String(drop.pullNumber)}`;
    scopes.set(key, { repositoryId: drop.repositoryId, pullNumber: drop.pullNumber });
  }
  return [...scopes.values()].sort(
    (left, right) => left.repositoryId - right.repositoryId || left.pullNumber - right.pullNumber,
  );
}

export function dropPreviewPrivateCacheIndex(
  cacheRootInput: string,
  scope: PreviewPrivateCacheScope,
): number {
  const cacheRoot = requireAbsolute(cacheRootInput, "cacheRoot");
  if (
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId <= 0 ||
    !Number.isSafeInteger(scope.pullNumber) ||
    scope.pullNumber <= 0
  ) {
    throw new Error("Scope indeks privat preview tidak valid");
  }
  const cache = openOciBuildCache({ cacheRoot });
  return cache.dropPrivateIndex({
    kind: "private",
    repositoryId: scope.repositoryId,
    pullNumber: scope.pullNumber,
  });
}

export function pullRequestStateFromPayload(payload: unknown): PreviewPullRequestState {
  if (!isRecord(payload)) return "unknown";
  if (payload["merged"] === true) return "merged";
  const state = payload["state"];
  if (state === "open") return "open";
  if (state === "closed") return "closed";
  return "unknown";
}

export async function reconcilePreviewPrivateCacheIndexes(options: {
  cacheRoot: string;
  repositoryId?: number | undefined;
  fetchPullRequest: (scope: PreviewPrivateCacheScope) => Promise<unknown>;
  hasActivePreview?: ((scope: PreviewPrivateCacheScope) => boolean) | undefined;
}): Promise<PreviewPrivateCacheCleanupResult> {
  const cacheRoot = requireAbsolute(options.cacheRoot, "cacheRoot");
  const result: PreviewPrivateCacheCleanupResult = {
    checked: 0,
    removedEntryIds: [],
    retained: [],
    errors: [],
  };
  const scopes = listPreviewPrivateScopes(cacheRoot).filter(
    (scope) => options.repositoryId === undefined || scope.repositoryId === options.repositoryId,
  );
  for (const scope of scopes) {
    if (options.hasActivePreview?.(scope) === true) {
      result.retained.push({ ...scope, reason: "sesi-aktif" });
      continue;
    }
    result.checked += 1;
    let state: PreviewPullRequestState;
    try {
      state = pullRequestStateFromPayload(await options.fetchPullRequest(scope));
    } catch (error) {
      result.errors.push({
        ...scope,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (state === "open" || state === "unknown") {
      result.retained.push({
        ...scope,
        reason: state === "open" ? "pr-masih-terbuka" : "status-pr-tidak-pasti",
      });
      continue;
    }
    try {
      const cache = openOciBuildCache({ cacheRoot });
      const matching = (entry: { scope: OciCacheScope }): boolean =>
        entry.scope.kind === "private" &&
        entry.scope.repositoryId === scope.repositoryId &&
        entry.scope.pullNumber === scope.pullNumber;
      const before = new Set(
        cache
          .catalog()
          .entries.filter(matching)
          .map((entry) => entry.id),
      );
      cache.dropPrivateIndex({
        kind: "private",
        repositoryId: scope.repositoryId,
        pullNumber: scope.pullNumber,
      });
      const remaining = new Set(
        cache
          .catalog()
          .entries.filter(matching)
          .map((entry) => entry.id),
      );
      for (const id of before) {
        if (!remaining.has(id)) result.removedEntryIds.push(id);
      }
    } catch (error) {
      result.errors.push({
        ...scope,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

function main(): void {
  const cacheRoot = process.env["GEMASTIK_PREVIEW_CACHE_ROOT"];
  if (!cacheRoot) throw new Error("GEMASTIK_PREVIEW_CACHE_ROOT wajib diisi");
  const scopes = listPreviewPrivateScopes(cacheRoot);
  const report = { cacheRoot: requireAbsolute(cacheRoot, "cacheRoot"), scopes };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `[preview-cache-retention] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
