import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import {
  createIsolatedPreviewRuntimeAdapter,
  loadPreviewHostLauncherConfig,
} from "./preview-runtime-adapter.ts";
import { createFailClosedPreviewRuntime } from "./preview-runtime.ts";
import type { PreviewRuntimeAdapter } from "./preview-runtime.ts";
import { normalizeCacheRootPath } from "./util.ts";

const DEFAULT_LAUNCHER_CONFIG = path.join(
  homedir(),
  ".gemastik",
  "config",
  "preview-launcher.json",
);

export function createPreviewRuntimeAdapter(input: {
  config: { stateRoot: string; cacheRoot?: string | undefined };
}): PreviewRuntimeAdapter {
  const configured = process.env["GEMASTIK_PREVIEW_LAUNCHER_CONFIG"];
  const candidates: string[] = [];
  if (configured !== undefined && configured.length > 0) {
    if (!path.isAbsolute(configured) || /[\0\r\n]/.test(configured)) {
      return createFailClosedPreviewRuntime("GEMASTIK_PREVIEW_LAUNCHER_CONFIG wajib absolut");
    }
    candidates.push(path.normalize(configured));
  } else {
    candidates.push(
      path.join(input.config.stateRoot, "preview-launcher.json"),
      DEFAULT_LAUNCHER_CONFIG,
    );
  }
  const file = candidates.find((candidate) => existsSync(candidate));
  if (file === undefined) {
    return createFailClosedPreviewRuntime(
      `Konfigurasi launcher preview tidak ditemukan: ${candidates.join(", ")}`,
    );
  }
  let launcherConfig: ReturnType<typeof loadPreviewHostLauncherConfig>;
  try {
    launcherConfig = loadPreviewHostLauncherConfig(file);
  } catch (error) {
    return createFailClosedPreviewRuntime(
      `Konfigurasi launcher preview tidak valid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (launcherConfig.stateRoot !== path.resolve(input.config.stateRoot)) {
    return createFailClosedPreviewRuntime(
      "stateRoot launcher preview tidak cocok dengan supervisor",
    );
  }
  if (input.config.cacheRoot === undefined && launcherConfig.buildCacheRoot === undefined) {
    return createIsolatedPreviewRuntimeAdapter({ config: launcherConfig });
  }
  if (input.config.cacheRoot === undefined || launcherConfig.buildCacheRoot === undefined) {
    return createFailClosedPreviewRuntime(
      "cacheRoot launcher preview dan supervisor preview wajib ditetapkan bersama",
    );
  }
  let supervisorCacheRoot: string;
  let launcherCacheRoot: string;
  try {
    supervisorCacheRoot = normalizeCacheRootPath(input.config.cacheRoot, "cacheRoot supervisor");
    launcherCacheRoot = normalizeCacheRootPath(launcherConfig.buildCacheRoot, "cacheRoot launcher");
  } catch (error) {
    return createFailClosedPreviewRuntime(
      `cacheRoot preview tidak valid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (supervisorCacheRoot !== launcherCacheRoot) {
    return createFailClosedPreviewRuntime(
      "cacheRoot launcher preview tidak cocok dengan supervisor preview",
    );
  }
  return createIsolatedPreviewRuntimeAdapter({ config: launcherConfig });
}
