import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserType } from "playwright";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isBrowserType(value: unknown): value is BrowserType {
  return (
    isRecord(value) &&
    typeof value["launch"] === "function" &&
    typeof value["connect"] === "function" &&
    typeof value["name"] === "function"
  );
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

function toImportSpecifier(value: string): string {
  return isAbsolutePath(value) ? pathToFileURL(value).href : value;
}

function windowsWingetCandidates(): string[] {
  const localAppData = process.env["LOCALAPPDATA"];
  if (!localAppData) return [];
  const wingetRoot = join(localAppData, "Microsoft", "WinGet", "Packages");
  const candidates: string[] = [];
  try {
    for (const packageDir of readdirSync(wingetRoot)) {
      if (!packageDir.startsWith("OpenJS.NodeJS")) continue;
      const packagePath = join(wingetRoot, packageDir);
      let nodeDirs: string[];
      try {
        nodeDirs = readdirSync(packagePath);
      } catch {
        continue;
      }
      for (const nodeDir of nodeDirs) {
        if (!nodeDir.startsWith("node-")) continue;
        const candidate = join(
          packagePath,
          nodeDir,
          "node_modules",
          "@playwright",
          "cli",
          "node_modules",
          "playwright",
          "index.mjs",
        );
        if (existsSync(candidate)) candidates.push(pathToFileURL(candidate).href);
      }
    }
  } catch {
    return candidates;
  }
  return candidates;
}

function globalModuleCandidates(): string[] {
  const candidates = [
    "/usr/local/lib/node_modules/playwright/index.mjs",
    "/usr/lib/node_modules/playwright/index.mjs",
    join(homedir(), ".npm-global", "lib", "node_modules", "playwright", "index.mjs"),
  ];
  return candidates
    .filter((candidate) => existsSync(candidate))
    .map((candidate) => pathToFileURL(candidate).href);
}

function candidateSpecifiers(): string[] {
  const explicit = process.env["PLAYWRIGHT_MODULE"]?.trim();
  if (explicit) return [toImportSpecifier(explicit)];
  return ["playwright", ...windowsWingetCandidates(), ...globalModuleCandidates()];
}

export async function loadChromium(): Promise<BrowserType> {
  const failures: string[] = [];
  for (const specifier of candidateSpecifiers()) {
    try {
      const loaded: unknown = await import(specifier);
      const chromium = isRecord(loaded) ? loaded["chromium"] : undefined;
      if (isBrowserType(chromium)) return chromium;
      failures.push(`${specifier}: modul tidak mengekspor chromium yang valid`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push(`${specifier}: ${reason}`);
    }
  }
  throw new Error(`Gagal memuat Playwright. ${failures.join(" | ")}`);
}
