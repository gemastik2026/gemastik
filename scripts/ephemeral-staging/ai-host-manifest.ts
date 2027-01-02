import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { resolveLocalHostLayout } from "./host-layout.ts";
import {
  AI_HOST_MANIFEST_FILE,
  generateAiHostManifest,
  loadVerifiedAiHostManifest,
  resolvePreviewHostAiReuse,
  writeAiHostManifest,
} from "./preview-ai-host.ts";

function usage(): string {
  return [
    "Pemakaian:",
    "  ai-host-manifest generate --source-root <dir> --image <referensi> --installation-id <id> [--out <path>]",
    "  ai-host-manifest verify [--manifest <path>] [--source-root <dir>]",
  ].join("\n");
}

function parseOptions(args: readonly string[]): Map<string, string> {
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index];
    if (key === undefined || !key.startsWith("--")) {
      throw new Error(`Argumen tidak dikenal: ${String(key)}`);
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Nilai untuk ${key} wajib diisi`);
    }
    if (options.has(key)) throw new Error(`Argumen ganda: ${key}`);
    options.set(key, value);
    index += 1;
  }
  return options;
}

function requireAbsoluteOption(options: Map<string, string>, key: string): string {
  const value = options.get(key);
  if (typeof value !== "string" || value.length === 0 || /[\0\r\n]/.test(value)) {
    throw new Error(`${key} wajib diisi`);
  }
  if (!path.isAbsolute(value)) throw new Error(`${key} wajib path absolut`);
  return path.resolve(value);
}

function defaultManifestPath(): string {
  return path.join(resolveLocalHostLayout().config, AI_HOST_MANIFEST_FILE);
}

function main(): void {
  const argv = process.argv.slice(2);
  const command = argv[0] ?? "";
  const options = parseOptions(argv.slice(1));
  if (command === "generate") {
    const sourceRoot = requireAbsoluteOption(options, "--source-root");
    const imageReference = options.get("--image");
    const installationId = options.get("--installation-id");
    if (typeof imageReference !== "string" || imageReference.length === 0) {
      throw new Error("--image wajib diisi");
    }
    if (typeof installationId !== "string" || installationId.length === 0) {
      throw new Error("--installation-id wajib diisi");
    }
    const out = options.has("--out")
      ? requireAbsoluteOption(options, "--out")
      : defaultManifestPath();
    const manifest = generateAiHostManifest({
      sourceRoot,
      installationId,
      imageReference,
    });
    writeAiHostManifest(out, manifest);
    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          manifest: out,
          imageId: manifest.image.imageId,
          profileKey: manifest.compatibility.profileKey,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }
  if (command === "verify") {
    const manifestPath = options.has("--manifest")
      ? requireAbsoluteOption(options, "--manifest")
      : defaultManifestPath();
    if (options.has("--source-root")) {
      const sourceRoot = requireAbsoluteOption(options, "--source-root");
      const decision = resolvePreviewHostAiReuse({ manifestPath, sourceRoot });
      process.stdout.write(JSON.stringify(decision, null, 2) + "\n");
      if (!decision.ok) process.exitCode = 1;
      return;
    }
    const verified = loadVerifiedAiHostManifest({ manifestPath });
    process.stdout.write(
      JSON.stringify(
        {
          ok: verified.ok,
          manifest: manifestPath,
          ...(verified.profileKey ? { profileKey: verified.profileKey } : {}),
          ...(verified.manifest ? { generatedAt: verified.manifest.generatedAt } : {}),
          errors: verified.errors,
        },
        null,
        2,
      ) + "\n",
    );
    if (!verified.ok) process.exitCode = 1;
    return;
  }
  throw new Error(usage());
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `[ai-host-manifest] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
