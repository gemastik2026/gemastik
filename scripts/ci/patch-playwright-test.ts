import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

export const PLAYWRIGHT_PATCH_VERSION = "1.66.1";

interface PatchReplacement {
  id: string;
  marker: string;
  from: string;
  to: string;
}

interface PatchFile {
  relativePath: string;
  replacements: PatchReplacement[];
}

interface PlaywrightPatchOptions {
  root?: string | undefined;
}

const LAST_FAILED_MARKER = "/* gemastik-no-artifacts:last-failed */";
const LAST_RUN_MARKER = "/* gemastik-no-artifacts:last-run */";
const SNAPSHOT_MARKER = "/* gemastik-no-artifacts:snapshot */";
const ERROR_CONTEXT_MARKER = "/* gemastik-no-artifacts:error-context */";

const PATCH_FILES: readonly PatchFile[] = [
  {
    relativePath: "lib/runner/index.js",
    replacements: [
      {
        id: "last-failed",
        marker: LAST_FAILED_MARKER,
        from:
          [
            "  async filterLastFailed() {",
            "    if (!this._lastRunFile)",
            "      return void 0;",
            "    try {",
            '      const lastRunInfo = JSON.parse(await import_fs15.default.promises.readFile(this._lastRunFile, "utf8"));',
            "      return lastRunInfo.failedTests;",
            "    } catch {",
            "      return void 0;",
            "    }",
            "  }",
          ].join("\n") + "\n",
        to:
          [
            "  async filterLastFailed() {",
            "    /* gemastik-no-artifacts:last-failed */",
            "    return void 0;",
            "  }",
          ].join("\n") + "\n",
      },
      {
        id: "last-run",
        marker: LAST_RUN_MARKER,
        from: [
          "  async onEnd(result) {",
          "    if (!this._lastRunFile || this._listMode)",
          "      return;",
          "    const lastRunInfo = {",
          "      status: result.status,",
          "      failedTests: this._suite?.allTests().filter((t2) => !t2.ok() || didNotRun(t2)).map((t2) => t2.id) || []",
          "    };",
          "    await import_fs15.default.promises.mkdir(import_path19.default.dirname(this._lastRunFile), { recursive: true });",
          "    await import_fs15.default.promises.writeFile(this._lastRunFile, JSON.stringify(lastRunInfo, void 0, 2));",
          "  }",
        ].join("\n"),
        to: [
          "  async onEnd(result) {",
          "    /* gemastik-no-artifacts:last-run */",
          "    return;",
          "  }",
        ].join("\n"),
      },
    ],
  },
  {
    relativePath: "lib/index.js",
    replacements: [
      {
        id: "snapshot",
        marker: SNAPSHOT_MARKER,
        from:
          [
            "  async _takePageSnapshot(context) {",
            "    if (process.env.PLAYWRIGHT_NO_COPY_PROMPT)",
            "      return;",
            "    if (this._testInfo.errors.length === 0)",
            "      return;",
            "    if (this._testInfo.errors.some((e) => e.errorContext))",
            "      return;",
            "    if (this._pageSnapshot)",
            "      return;",
            "    const page = context.pages()[0];",
            "    if (!page)",
            "      return;",
            "    try {",
            "      await page._wrapApiCall(async () => {",
            '        this._pageSnapshot = await page.ariaSnapshot({ mode: "ai", timeout: 5e3 });',
            "      }, { internal: true });",
            "    } catch (error) {",
            '      debugLogger.log("error", `failed to capture aria snapshot: ${error}`);',
            "    }",
            "  }",
          ].join("\n") + "\n",
        to:
          [
            "  async _takePageSnapshot(context) {",
            "    /* gemastik-no-artifacts:snapshot */",
            "    return;",
            "  }",
          ].join("\n") + "\n",
      },
      {
        id: "error-context",
        marker: ERROR_CONTEXT_MARKER,
        from: [
          "    if (this._testInfo.errors.length > 0) {",
          "      const hasMatcherAriaSnapshot = this._testInfo.errors.some((e) => e.errorContext);",
          "      const errorContextContent = (0, import_errorContext.buildErrorContext)({",
          "        titlePath: this._testInfo.titlePath,",
          "        location: { file: this._testInfo.file, line: this._testInfo.line, column: this._testInfo.column },",
          "        errors: this._testInfo.errors,",
          "        pageSnapshot: hasMatcherAriaSnapshot ? void 0 : this._pageSnapshot",
          "      });",
          "      if (errorContextContent) {",
          '        const filePath = this._testInfo.outputPath("error-context.md");',
          '        await import_fs.default.promises.writeFile(filePath, errorContextContent, "utf8");',
          "        this._testInfo._attach({",
          '          name: "error-context",',
          '          contentType: "text/markdown",',
          "          path: filePath",
          "        }, void 0);",
          "      }",
          "    }",
        ].join("\n"),
        to: ["    /* gemastik-no-artifacts:error-context */"].join("\n"),
      },
    ],
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveRoot(options: PlaywrightPatchOptions): string {
  return path.resolve(options.root ?? process.cwd());
}

function resolvePlaywrightDir(root: string): string {
  const packageDir = path.join(root, "node_modules", "playwright");
  if (!existsSync(packageDir)) {
    throw new Error(
      `Paket playwright tidak ditemukan di ${path.relative(root, packageDir)}; patch Playwright ${PLAYWRIGHT_PATCH_VERSION} tidak dapat diterapkan`,
    );
  }
  return realpathSync(packageDir);
}

function resolvePatchTarget(playwrightDir: string, relativePath: string): string {
  const target = path.join(playwrightDir, relativePath);
  const relative = path.relative(playwrightDir, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Target patch Playwright keluar dari node_modules/playwright: ${relativePath}`);
  }
  if (!existsSync(target)) {
    throw new Error(
      `Berkas patch Playwright tidak ditemukan: node_modules/playwright/${relativePath}`,
    );
  }
  const stat = lstatSync(target);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(
      `Target patch Playwright harus berkas reguler tanpa symlink: node_modules/playwright/${relativePath}`,
    );
  }
  const realTarget = realpathSync(target);
  const realRelative = path.relative(playwrightDir, realTarget);
  if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
    throw new Error(
      `Target patch Playwright keluar dari node_modules/playwright: node_modules/playwright/${relativePath}`,
    );
  }
  return realTarget;
}

function readPatchTarget(
  playwrightDir: string,
  relativePath: string,
): { file: string; content: string } {
  const file = resolvePatchTarget(playwrightDir, relativePath);
  return { file, content: readFileSync(file, "utf8") };
}

function assertPlaywrightVersion(playwrightDir: string): void {
  const manifestFile = resolvePatchTarget(playwrightDir, "package.json");
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestFile, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Manifest playwright tidak dapat diurai");
  }
  if (
    !isRecord(manifest) ||
    manifest["name"] !== "playwright" ||
    manifest["version"] !== PLAYWRIGHT_PATCH_VERSION
  ) {
    const version = isRecord(manifest) ? String(manifest["version"]) : "tidak diketahui";
    throw new Error(
      `Versi playwright terpasang ${version} tidak didukung; patch hanya untuk playwright ${PLAYWRIGHT_PATCH_VERSION}`,
    );
  }
}

function hasCompleteMarkers(content: string, file: PatchFile): boolean {
  return file.replacements.every((replacement) => content.includes(replacement.marker));
}

function hasAnyMarker(content: string, file: PatchFile): boolean {
  return file.replacements.some((replacement) => content.includes(replacement.marker));
}

function applyFilePatch(file: PatchFile, content: string): string {
  const markers = file.replacements.filter((replacement) => content.includes(replacement.marker));
  if (markers.length === file.replacements.length) return content;
  if (markers.length > 0) {
    throw new Error(
      `Patch Playwright ${file.relativePath} terpasang sebagian; perbaiki node_modules/playwright dengan pemasangan ulang bersih`,
    );
  }
  let next = content;
  for (const replacement of file.replacements) {
    const occurrences = next.split(replacement.from).length - 1;
    if (occurrences !== 1) {
      throw new Error(
        `Blok sumber playwright ${file.relativePath} untuk patch ${replacement.id} tidak dikenali (ditemukan ${String(occurrences)}); patch hanya untuk playwright ${PLAYWRIGHT_PATCH_VERSION}`,
      );
    }
    next = next.replace(replacement.from, replacement.to);
  }
  for (const replacement of file.replacements) {
    if (!next.includes(replacement.marker)) {
      throw new Error(
        `Patch Playwright ${file.relativePath} (${replacement.id}) gagal menghasilkan penanda yang diharapkan`,
      );
    }
  }
  return next;
}

export function patchPlaywrightTest(options: PlaywrightPatchOptions = {}): {
  root: string;
  changed: string[];
} {
  const root = resolveRoot(options);
  const playwrightDir = resolvePlaywrightDir(root);
  assertPlaywrightVersion(playwrightDir);
  const changed: string[] = [];
  for (const patchFile of PATCH_FILES) {
    const { file, content } = readPatchTarget(playwrightDir, patchFile.relativePath);
    const next = applyFilePatch(patchFile, content);
    if (next !== content) {
      writeFileSync(file, next, "utf8");
      changed.push(patchFile.relativePath);
    }
  }
  return { root, changed };
}

export function verifyPlaywrightTestPatch(options: PlaywrightPatchOptions = {}): void {
  const root = resolveRoot(options);
  const playwrightDir = resolvePlaywrightDir(root);
  assertPlaywrightVersion(playwrightDir);
  for (const patchFile of PATCH_FILES) {
    const { content } = readPatchTarget(playwrightDir, patchFile.relativePath);
    if (!hasCompleteMarkers(content, patchFile) || !hasAnyMarker(content, patchFile)) {
      throw new Error(
        `Patch Playwright ${PLAYWRIGHT_PATCH_VERSION} belum terpasang pada node_modules/playwright/${patchFile.relativePath}; jalankan node scripts/ci/patch-playwright-test.ts`,
      );
    }
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && invokedPath === path.resolve(import.meta.filename)) {
  const root = process.cwd();
  if (existsSync(path.join(root, "node_modules", "playwright"))) {
    const result = patchPlaywrightTest();
    if (result.changed.length > 0) {
      process.stdout.write(
        `Patch Playwright ${PLAYWRIGHT_PATCH_VERSION} diterapkan: ${result.changed.join(", ")}\n`,
      );
    }
  }
}
