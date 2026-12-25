import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "../..");
const SQL_PATTERN = /\.sql$/i;

const LEGACY_SQL = new Map<string, string>([
  [
    "systems/ai-plane/firecrawl/init-nuq.sql",
    "3ef44768e7bb308f58e56f230ad12fb0cd02ef722384ce26ff14956da078d01b",
  ],
  [
    "systems/ai-plane/migrations/001_ai_plane_control.sql",
    "5ef3d1eba1acf235655f6696e75fb9fe5156b4bb38eadab12fe60cabc75a5ab4",
  ],
  [
    "systems/ai-plane/migrations/002_model_leases.sql",
    "a53ac8432fc0f6ed68c04f4587a75b3e7a7f9210d96b274eccc074251f2c550e",
  ],
  [
    "systems/platform/api/src/database/sql/0001-baseline.sql",
    "4f8a8f779b6213177656b6c06df5f54ad7ca1d72612a53118dff14eca28075ec",
  ],
  [
    "systems/platform/api/src/database/sql/0002-local-identity.sql",
    "671264a127552ace2c448d4009517e64f89924838f16543ab616e6f7c0e7b8b1",
  ],
  [
    "systems/platform/api/src/database/sql/0003-remove-skill-creator.sql",
    "70e04937a116345acf6eee41a6e41598674d0d5273be1e2318bb4b95fb5d8287",
  ],
  [
    "systems/platform/api/src/database/sql/0004-remove-invitations-and-email.sql",
    "8f5139ac08ce4a3116453ff45cb8373c4f96d52c76a95a2e736e1b2cf6838991",
  ],
  [
    "systems/platform/api/src/database/sql/0005-knowledge-publication-claim.sql",
    "0f28b1be9c5306325bf6de7e93705adbbb7317b8db85611e30f8c8562e6a8525",
  ],
  [
    "systems/platform/api/src/database/sql/0006-web-scrape-markdown-draft.sql",
    "2e14d9d6d83da5694a756f86f93f9fdccc9c75fecfde1d06a2e3c8d266413602",
  ],
  [
    "systems/platform/api/src/database/sql/0007-skill-lifecycle-updated-by.sql",
    "16d9458a4c1d8b77debdfdfee02d964da7b69d9f6a1d6d07bc367d283afb26a7",
  ],
  [
    "systems/platform/api/src/database/sql/0008-knowledge-generations-and-agent-operations.sql",
    "4d4c8c1a89be79f00b5048530d121edb6e2556bdd9ab99df030ee8a41b776165",
  ],
  [
    "systems/platform/api/src/database/sql/0009-mcp-institution-integration.sql",
    "ffa689617a1ca7a4af4c4c306047ec82571c1fe2ffbae275f673ab4ba4793b65",
  ],
  [
    "systems/platform/api/src/database/sql/0010-service-skill-registry.sql",
    "2b6d53bdfd855505c4de74ff22280de1c271f54ab81bae6a87b99524e2fce1f8",
  ],
  [
    "systems/platform/api/src/database/sql/0011-mcp-skill-catalog-cutover.sql",
    "9326ab2c494a971dae594ec7c873c8a39384d9cb666ff0d1d6600f8408056a6b",
  ],
  [
    "systems/platform/api/src/database/sql/0012-service-skill-readiness.sql",
    "59dbff2368ba6f0f3ecdd46a40bc6c341ecf961e6acd7092b6863a59117cef3b",
  ],
  [
    "systems/platform/api/src/database/sql/0013-service-plan.sql",
    "52cc0bca83b1797cbf920cfd255fe1f1d2d84a382d10c5e4352d25c592774e11",
  ],
  [
    "systems/platform/api/src/database/sql/0014-interactive-form-drafts.sql",
    "2ac5d6794cb1ad76016486b25ad8362f865d4376963e275a1a0fcb033224f9a5",
  ],
  [
    "systems/platform/api/src/database/sql/0015-remove-pending-form-proposals.sql",
    "ee2cc6f60d72fd7be01be239afc369665c23d4fe38a76679028aafab0680640a",
  ],
  [
    "systems/platform/api/src/database/sql/0016-knowledge-federated-retrieval.sql",
    "f40a49804a77519057d0a5ae12fc20bff9626042e57a8427a307f8c85338fe0f",
  ],
  [
    "systems/platform/api/src/database/sql/0017-mcp-publication-and-ownership.sql",
    "4f840326459a6209555a200104783ef9a87378757796adc21320cf4f68c796c9",
  ],
  [
    "systems/platform/api/src/database/sql/0018-mcp-published-toolset.sql",
    "cb734e44cba39da0e7e62ac3fb3fb84815ee3010e73a4f4f00e04461a58b6d73",
  ],
  [
    "systems/platform/api/src/database/sql/0019-mcp-draft-isolation-and-session-lifecycle.sql",
    "0e393b6da6823fd49d3f8bc68954258ea00fcaf83eddeeb0f45dc6f804726060",
  ],
  [
    "systems/platform/api/src/database/sql/0020-routing-contracts-catalog.sql",
    "4307d39bee85b5362fded8bf88ceac2bd73c5ad79260e0e6d5139d1d214a6e50",
  ],
  [
    "systems/platform/api/src/database/sql/0021-turn-idempotency.sql",
    "4bad2f036dfd3ec1cebac87592e935a3494ebcf89e3f0577bdf09e9c18e82b64",
  ],
  [
    "systems/platform/api/src/database/sql/0022-service-offer-unavailable.sql",
    "c80e0618ec6c40a0aaf27e4bc4b6211cddd4e929595325bd2358980676db656c",
  ],
  [
    "systems/platform/api/src/database/sql/0023-mcp-publication-revision-validation.sql",
    "8bc377dfd64db67f83053332c9430a7f735b1f7ff678bf5b2d25e915b5839be2",
  ],
  [
    "systems/platform/api/src/database/sql/0024-service-offer-history.sql",
    "38b189a39ba531d35a29795790ea7ab450a0b8c6400e3b98e989845c7030fe5c",
  ],
  [
    "systems/platform/api/src/database/sql/0025-mcp-endpoint-consolidation.sql",
    "a64a5ccf130a32a1c999cc1e2a62b549a890a3c7088aff3533a379d3a0590bf2",
  ],
  [
    "systems/ppid/api/src/database/sql/0001-baseline.sql",
    "cb57479ae64a0e6a3f2bcb963b367bf623a1ccbe09312fcb2be743dd1521e1bc",
  ],
  [
    "systems/ppid/api/src/database/sql/0002-service-timing.sql",
    "b1bcb56ce8bd91fb9409a03c42e2186e5ec4ab8c3c08f0129bfb559aa5e2bd03",
  ],
]);

interface SelectedFile {
  absolute: string;
  relative: string | null;
  argument: string;
}

function sha256Lf(bytes: Buffer): string {
  const normalized = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte === 0x0d && bytes[index + 1] === 0x0a) continue;
    if (byte !== undefined) {
      normalized[length] = byte;
      length += 1;
    }
  }
  return createHash("sha256").update(normalized.subarray(0, length)).digest("hex");
}

function repositorySqlFiles(): string[] {
  const output = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    },
  );
  return output
    .split("\0")
    .filter((file) => file && SQL_PATTERN.test(file))
    .map((file) => file.replace(/\\/g, "/"))
    .sort((left, right) => left.localeCompare(right));
}

function relativeToRoot(absolute: string): string | null {
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative.replace(/\\/g, "/");
}

function addFile(selected: Map<string, SelectedFile>, absolute: string): void {
  if (selected.has(absolute)) return;
  const relative = relativeToRoot(absolute);
  selected.set(absolute, {
    absolute,
    relative,
    argument: relative ?? absolute,
  });
}

function selectFiles(args: string[]): SelectedFile[] {
  if (args.length === 0) {
    const selected = new Map<string, SelectedFile>();
    for (const relative of repositorySqlFiles()) {
      const absolute = path.resolve(root, relative);
      if (!existsSync(absolute)) throw new Error(`Berkas SQL tidak ditemukan: ${relative}`);
      if (!statSync(absolute).isFile()) throw new Error(`Bukan berkas SQL: ${relative}`);
      addFile(selected, absolute);
    }
    return [...selected.values()];
  }
  const selected = new Map<string, SelectedFile>();
  const allRepositoryFiles = repositorySqlFiles();
  for (const arg of args) {
    const absolute = path.resolve(process.cwd(), arg);
    if (!existsSync(absolute)) throw new Error(`Berkas tidak ditemukan: ${arg}`);
    const stat = statSync(absolute);
    if (stat.isDirectory()) {
      const relativeDirectory = relativeToRoot(absolute);
      if (relativeDirectory === null && path.resolve(absolute) !== root) {
        throw new Error(`Direktori di luar repositori: ${arg}`);
      }
      const prefix = relativeDirectory ?? "";
      const matches = allRepositoryFiles.filter((file) =>
        prefix === "" ? true : file.startsWith(`${prefix}/`),
      );
      if (matches.length === 0 && path.resolve(absolute) === root) {
        return [];
      }
      for (const relative of matches) {
        const file = path.resolve(root, relative);
        if (!existsSync(file)) throw new Error(`Berkas SQL tidak ditemukan: ${relative}`);
        if (!statSync(file).isFile()) throw new Error(`Bukan berkas SQL: ${relative}`);
        addFile(selected, file);
      }
    } else if (stat.isFile()) {
      const relative = relativeToRoot(absolute);
      if (relative === null) throw new Error(`Berkas di luar repositori: ${arg}`);
      if (!SQL_PATTERN.test(relative)) throw new Error(`Bukan berkas SQL: ${arg}`);
      addFile(selected, absolute);
    } else {
      throw new Error(`Bukan berkas atau direktori: ${arg}`);
    }
  }
  return [...selected.values()].sort((left, right) => left.argument.localeCompare(right.argument));
}

function main(): number {
  const files = selectFiles(process.argv.slice(2));
  const targets: string[] = [];
  const historical: string[] = [];
  const aliases: string[] = [];
  const ownership: string[] = [];
  for (const file of files) {
    const legacyHash = file.relative === null ? undefined : LEGACY_SQL.get(file.relative);
    let destination = targets;
    if (
      legacyHash &&
      file.relative !== null &&
      legacyHash === sha256Lf(readFileSync(file.absolute))
    ) {
      destination = historical;
      if (/^systems\/platform\/api\/src\/database\/sql\/(0001|0012|0018)-/.test(file.relative))
        destination = aliases;
      if (file.relative.endsWith("/0017-mcp-publication-and-ownership.sql"))
        destination = ownership;
    }
    destination.push(file.argument);
  }
  const exceptions = "CP01,CP02,CP03,CP04,LT01,LT02,LT03,LT05,LT06,LT09,LT13,LT14,LT15,RF04";
  const runs: Array<[string[], string[]]> = [
    [historical, ["--exclude-rules", exceptions]],
    [aliases, ["--exclude-rules", exceptions + ",AL01"]],
    [ownership, ["--exclude-rules", exceptions + ",AL01,AL03,RF01,AM04,ST09"]],
    [targets, []],
  ];
  for (const [paths, options] of runs) {
    if (!paths.length) continue;
    const result = spawnSync("sqlfluff", ["lint", "--disable-noqa", ...options, ...paths], {
      cwd: root,
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  console.log("SQL diperiksa", {
    ketat: targets.length,
    historis: historical.length + aliases.length + ownership.length,
  });
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
