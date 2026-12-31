import path from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import type {
  InstallationAsset,
  InventoryConsumers,
  InventoryOwnership,
  InventoryScope,
} from "./installation-inventory.ts";
import {
  assertNoSecrets,
  INVENTORY_SCHEMA_VERSION,
  REPOSITORY,
  REPOSITORY_ID,
} from "./installation-inventory.ts";
import { validateInstallationId } from "./host-layout.ts";
import { atomicWriteFile, isRecord, pathInside } from "./util.ts";

export type ScopeCheckStatus = "complete" | "incomplete";

export interface ScopeReport {
  scope: InventoryScope;
  status: ScopeCheckStatus;
  reason: string | null;
  checkedAt: string;
}

export interface InventoryChange {
  assetId: string | null;
  name: string;
  change: "added" | "moved" | "shared" | "removed" | "changed";
  from: string | null;
  to: string | null;
  verification: string;
  sizeDeltaBytes: number | null;
}

export interface RemainingWorkItem {
  name: string;
  location: string;
  ownership: InventoryOwnership;
  risk: string;
  owner: string;
  nextAction: string;
  due: string | null;
}

export interface CredentialRecord {
  name: string;
  identity: string;
  expiresAt: string | null;
  scope: InventoryScope;
}

export interface SnapshotArchivePaths {
  complete: boolean;
  directory: string;
  markdown: string;
  json: string;
  latestMarkdown: string | null;
  latestJson: string | null;
  reportMarkdown: string | null;
  reportJson: string | null;
}

export interface InventoryTotals {
  assetCount: number;
  activeCount: number;
  retainedCount: number;
  excludedCount: number;
  totalBytes: number;
  activeBytes: number;
  retainedBytes: number;
}

export interface InventorySnapshot {
  schemaVersion: 1;
  kind: "gemastik-inventory-snapshot";
  generatedAt: string;
  host: string;
  installationId: string;
  repository: string;
  repositoryId: number;
  releaseSha: string;
  scopes: ScopeReport[];
  assets: InstallationAsset[];
  changes: InventoryChange[];
  remainingWork: RemainingWorkItem[];
  accessRecords: CredentialRecord[];
  operationalGuide: string[];
  totals: InventoryTotals;
  archive?: SnapshotArchivePaths | undefined;
}

const SCOPE_ORDER: readonly InventoryScope[] = [
  "server",
  "system",
  "docker",
  "ai-plane",
  "laptop",
  "github",
];

export function sortScopeReports(scopes: readonly ScopeReport[]): ScopeReport[] {
  return [...scopes].sort((left, right) => {
    const li = SCOPE_ORDER.indexOf(left.scope);
    const ri = SCOPE_ORDER.indexOf(right.scope);
    if (li !== ri) return li - ri;
    return left.scope.localeCompare(right.scope);
  });
}

export function computeTotals(assets: readonly InstallationAsset[]): InventoryTotals {
  let activeCount = 0;
  let retainedCount = 0;
  let excludedCount = 0;
  let totalBytes = 0;
  let activeBytes = 0;
  let retainedBytes = 0;
  for (const asset of assets) {
    const size = asset.sizeBytes ?? 0;
    totalBytes += size;
    if (asset.ownership !== "project-exclusive") excludedCount += 1;
    if (asset.status === "active") {
      activeCount += 1;
      activeBytes += size;
    } else if (asset.status === "retained") {
      retainedCount += 1;
      retainedBytes += size;
    }
  }
  return {
    assetCount: assets.length,
    activeCount,
    retainedCount,
    excludedCount,
    totalBytes,
    activeBytes,
    retainedBytes,
  };
}

export function normalizeSnapshot(snapshot: InventorySnapshot): InventorySnapshot {
  const normalized: InventorySnapshot = {
    ...snapshot,
    scopes: sortScopeReports(snapshot.scopes),
    changes: [...snapshot.changes],
    remainingWork: [...snapshot.remainingWork],
    accessRecords: [...snapshot.accessRecords],
    operationalGuide: [...snapshot.operationalGuide],
    totals: computeTotals(snapshot.assets),
  };
  if (snapshot.archive) normalized.archive = { ...snapshot.archive };
  return normalized;
}

export function isSnapshotComplete(snapshot: InventorySnapshot): boolean {
  return (
    snapshot.scopes.length > 0 && snapshot.scopes.every((scope) => scope.status === "complete")
  );
}

export function snapshotToJson(snapshot: InventorySnapshot): InventorySnapshot {
  return normalizeSnapshot(snapshot);
}

export function snapshotToJsonText(snapshot: InventorySnapshot): string {
  return JSON.stringify(normalizeSnapshot(snapshot), null, 2) + "\n";
}

function isInventorySnapshot(value: unknown): value is InventorySnapshot {
  if (!isRecord(value)) return false;
  if (value["schemaVersion"] !== INVENTORY_SCHEMA_VERSION) return false;
  if (value["kind"] !== "gemastik-inventory-snapshot") return false;
  if (
    typeof value["generatedAt"] !== "string" ||
    typeof value["host"] !== "string" ||
    typeof value["installationId"] !== "string" ||
    typeof value["releaseSha"] !== "string"
  ) {
    return false;
  }
  if (value["repository"] !== REPOSITORY || value["repositoryId"] !== REPOSITORY_ID) return false;
  for (const key of ["scopes", "assets", "changes", "remainingWork", "accessRecords"] as const) {
    const list = value[key];
    if (!Array.isArray(list)) return false;
    if (!list.every((item: unknown) => isRecord(item))) return false;
  }
  const guide = value["operationalGuide"];
  if (!Array.isArray(guide) || !guide.every((item: unknown) => typeof item === "string")) {
    return false;
  }
  if (!isRecord(value["totals"])) return false;
  if (value["archive"] !== undefined && !isRecord(value["archive"])) return false;
  return true;
}

export function validateSnapshot(value: unknown): InventorySnapshot {
  if (!isRecord(value)) throw new Error("Snapshot inventaris tidak valid");
  if (value["schemaVersion"] !== INVENTORY_SCHEMA_VERSION) {
    throw new Error("Versi snapshot tidak didukung");
  }
  if (value["kind"] !== "gemastik-inventory-snapshot") {
    throw new Error("Jenis snapshot tidak dikenal");
  }
  if (typeof value["installationId"] !== "string") throw new Error("ID instalasi snapshot rusak");
  validateInstallationId(value["installationId"]);
  if (value["repository"] !== REPOSITORY || value["repositoryId"] !== REPOSITORY_ID) {
    throw new Error("Identitas repositori snapshot tidak cocok");
  }
  if (typeof value["generatedAt"] !== "string" || typeof value["host"] !== "string") {
    throw new Error("Metadata snapshot tidak valid");
  }
  if (!Array.isArray(value["scopes"]) || !Array.isArray(value["assets"])) {
    throw new Error("Daftar scope atau aset snapshot tidak valid");
  }
  assertNoSecrets(value, "snapshot");
  if (!isInventorySnapshot(value)) {
    throw new Error("Snapshot inventaris tidak valid");
  }
  return value;
}

function sanitizeCell(value: string): string {
  let output = "";
  for (const character of value) {
    if (character === "\r" || character === "\n") {
      output += " ";
    } else if (character === "\\" || character === "|") {
      output += `\\${character}`;
    } else {
      output += character;
    }
  }
  return output.trim() || "-";
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return "-";
  if (bytes < 1024) return `${String(bytes)} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unitIndex] ?? "TiB"}`;
}

function formatConsumers(consumers: InventoryConsumers): string {
  switch (consumers) {
    case "nightly":
      return "nightly";
    case "preview":
      return "preview";
    case "both":
      return "nightly dan preview";
    case "none":
      return "tidak ada";
  }
}

function formatOwnership(ownership: InventoryOwnership): string {
  switch (ownership) {
    case "project-exclusive":
      return "eksklusif";
    case "shared":
      return "bersama";
    case "out-of-scope":
      return "di luar scope";
    case "unknown":
      return "tidak diketahui";
  }
}

function evidenceText(asset: InstallationAsset): string {
  const parts = [asset.verification];
  if (asset.lastUsedAt) parts.push(`terakhir dipakai ${asset.lastUsedAt}`);
  if (asset.lastVerifiedAt) parts.push(`diverifikasi ${asset.lastVerifiedAt}`);
  return parts.filter((part) => part.trim().length > 0).join("; ");
}

function assetRow(asset: InstallationAsset): string {
  const cells = [
    asset.name,
    `${asset.location}${asset.id ? ` (ID: ${asset.id})` : ""}`,
    asset.owner,
    asset.function,
    formatConsumers(asset.consumers),
    evidenceText(asset),
    asset.sizeBytes === null ? "-" : formatBytes(asset.sizeBytes),
    `${asset.status} / ${asset.state}`,
    asset.cleanupAction,
    formatOwnership(asset.ownership),
  ];
  return `| ${cells.map((cell) => sanitizeCell(cell)).join(" | ")} |`;
}

const ASSET_HEADER = [
  "Nama",
  "Lokasi / ID",
  "Pemilik",
  "Fungsi",
  "Pemakai",
  "Bukti pemakaian terakhir",
  "Ukuran",
  "Status",
  "Tindakan saat proyek selesai",
  "Kepemilikan",
];

function assetTable(assets: readonly InstallationAsset[]): string[] {
  if (assets.length === 0) return ["Tidak ada aset pada kelompok ini."];
  const lines = [
    `| ${ASSET_HEADER.join(" | ")} |`,
    `| ${ASSET_HEADER.map(() => "---").join(" | ")} |`,
  ];
  for (const asset of assets) lines.push(assetRow(asset));
  return lines;
}

function isInUse(asset: InstallationAsset): boolean {
  if (asset.ownership === "out-of-scope")
    return asset.state !== "absent" && asset.status !== "removed";
  return asset.status === "active";
}

function isRetained(asset: InstallationAsset): boolean {
  return asset.status === "retained" && asset.ownership !== "out-of-scope";
}

export function renderSnapshotMarkdown(snapshot: InventorySnapshot): string {
  const normalized = normalizeSnapshot(snapshot);
  const complete = isSnapshotComplete(normalized);
  const archive = normalized.archive;
  const lines: string[] = [];
  lines.push("# Inventaris infrastruktur Gemastik");
  lines.push("");
  lines.push(`- Waktu pemeriksaan: ${normalized.generatedAt}`);
  lines.push(`- Host: ${normalized.host}`);
  lines.push(`- ID instalasi: ${normalized.installationId}`);
  lines.push(`- Repositori: ${normalized.repository} (ID ${String(normalized.repositoryId)})`);
  lines.push(`- SHA rilis: ${normalized.releaseSha}`);
  lines.push(`- Status kelengkapan: ${complete ? "lengkap" : "belum lengkap"}`);
  lines.push(
    `- Status per scope: ${normalized.scopes
      .map((scope) => `${scope.scope}=${scope.status}${scope.reason ? ` (${scope.reason})` : ""}`)
      .join("; ")}`,
  );
  if (archive) {
    lines.push(`- Direktori arsip: ${archive.directory}`);
    lines.push(`- Arsip Markdown: ${archive.markdown}`);
    lines.push(`- Arsip JSON: ${archive.json}`);
    if (archive.reportMarkdown) lines.push(`- Laporan: ${archive.reportMarkdown}`);
    if (archive.reportJson) lines.push(`- JSON laporan: ${archive.reportJson}`);
  }
  lines.push(
    `- Ringkasan: ${String(normalized.totals.assetCount)} aset, ${String(normalized.totals.activeCount)} aktif, ${String(normalized.totals.retainedCount)} disimpan, ${String(normalized.totals.excludedCount)} bersama/di luar scope`,
  );
  lines.push("");

  lines.push("## Masih dipakai");
  lines.push("");
  lines.push(...assetTable(normalized.assets.filter((asset) => isInUse(asset))));
  lines.push("");

  lines.push("## Disimpan untuk digunakan kembali");
  lines.push("");
  lines.push(...assetTable(normalized.assets.filter((asset) => isRetained(asset))));
  lines.push("");

  lines.push("## Perubahan sejak inventaris awal");
  lines.push("");
  if (normalized.changes.length === 0) {
    lines.push("Tidak ada perubahan tercatat dibandingkan pembanding yang tersedia.");
  } else {
    lines.push("| Aset | Perubahan | Dari | Ke | Verifikasi | Selisih ukuran |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const change of normalized.changes) {
      lines.push(
        `| ${[
          change.name || change.assetId || "-",
          change.change,
          change.from ?? "-",
          change.to ?? "-",
          change.verification,
          change.sizeDeltaBytes === null
            ? "-"
            : `${change.sizeDeltaBytes >= 0 ? "+" : ""}${formatBytes(change.sizeDeltaBytes)}`,
        ]
          .map((cell) => sanitizeCell(cell))
          .join(" | ")} |`,
      );
    }
  }
  lines.push("");

  lines.push("## Sisa pekerjaan");
  lines.push("");
  const incomplete = normalized.scopes.filter((scope) => scope.status !== "complete");
  if (incomplete.length === 0 && normalized.remainingWork.length === 0) {
    lines.push("Tidak ada sisa pekerjaan tercatat.");
  }
  if (incomplete.length > 0) {
    for (const scope of incomplete) {
      lines.push(
        `- Scope \`${scope.scope}\` belum lengkap: ${scope.reason ?? "penyebab tidak diketahui"}`,
      );
    }
  }
  for (const item of normalized.remainingWork) {
    lines.push(
      `- **${item.name}** (${item.location}) — pemilik: ${item.owner}; risiko: ${item.risk}; berikutnya: ${item.nextAction}${item.due ? `; tenggat: ${item.due}` : ""}; kepemilikan: ${formatOwnership(item.ownership)}`,
    );
  }
  lines.push("");
  if (normalized.accessRecords.length > 0) {
    lines.push("Kredensial tercatat (identitas dan masa berlaku tanpa nilai):");
    lines.push("");
    lines.push("| Nama | Identitas | Kedaluwarsa | Scope |");
    lines.push("| --- | --- | --- | --- |");
    for (const credential of normalized.accessRecords) {
      lines.push(
        `| ${[credential.name, credential.identity, credential.expiresAt ?? "-", credential.scope]
          .map((cell) => sanitizeCell(cell))
          .join(" | ")} |`,
      );
    }
    lines.push("");
  }

  lines.push("## Panduan operasional");
  lines.push("");
  const guide = [...normalized.operationalGuide];
  if (guide.length === 0) {
    guide.push(
      "Periksa kesehatan layanan dengan `systemctl --user status gemastik-supervisor.service` dan `systemctl --user status gemastik-preview-proxy.service`.",
      "Perbarui inventaris dengan menjalankan `npm run infra:decommission -- inventory --host ai-server --scope all --report-dir evidence/infra-inventory` dari checkout tepercaya.",
      "Rotasi kredensial sebelum tanggal kedaluwarsa pada tabel kredensial; jangan menyalin nilai rahasia ke laporan.",
      "Hentikan dan bersihkan per kelompok aset mengikuti kolom tindakan saat proyek selesai; pertahankan aset bersama dan di luar scope.",
      "Verifikasi hasil dengan `npm run infra:decommission -- verify --plan <rencana>` dan periksa kode keluar 0 bersih, 2 belum lengkap, 1 gagal/residu.",
    );
  }
  guide.forEach((step, index) => {
    lines.push(`${String(index + 1)}. ${step}`);
  });
  lines.push("");
  return lines.join("\n");
}

export interface WriteInventoryReportOptions {
  snapshot: InventorySnapshot;
  reportDir: string;
  archiveDir: string;
  archiveRoot: string;
}

export interface WriteInventoryReportResult {
  complete: boolean;
  snapshot: InventorySnapshot;
  markdown: string;
  json: string;
  archiveMarkdown: string;
  archiveJson: string;
  reportMarkdown: string;
  reportJson: string;
  latestMarkdown: string | null;
  latestJson: string | null;
}

function timestampToken(iso: string): string {
  const safe = iso.replace(/[:.]/g, "-").replace(/[^A-Za-z0-9_-]/g, "");
  return safe.length > 0 ? safe : "snapshot";
}

export function writeInventoryReport(
  options: WriteInventoryReportOptions,
): WriteInventoryReportResult {
  const validated = validateSnapshot(options.snapshot);
  const complete = isSnapshotComplete(validated);
  const timestamp = timestampToken(validated.generatedAt);
  const installationId = validated.installationId;
  const reportDir = path.resolve(options.reportDir);
  const archiveRoot = path.resolve(options.archiveRoot);
  const archiveDir = path.resolve(options.archiveDir);
  if (!pathInside(archiveRoot, archiveDir)) {
    throw new Error("Direktori arsip laporan keluar dari root arsip");
  }
  mkdirSync(archiveDir, { recursive: true, mode: 0o700 });
  mkdirSync(reportDir, { recursive: true });

  const archiveMarkdown = path.join(archiveDir, `${timestamp}.md`);
  const archiveJson = path.join(archiveDir, `${timestamp}.json`);
  const latestMarkdown = path.join(reportDir, "latest.md");
  const latestJson = path.join(reportDir, "latest.json");
  const partialMarkdown = path.join(reportDir, `${timestamp}.partial.md`);
  const partialJson = path.join(reportDir, `${timestamp}.partial.json`);

  const reportMarkdown = complete ? latestMarkdown : partialMarkdown;
  const reportJson = complete ? latestJson : partialJson;

  const withArchive: InventorySnapshot = normalizeSnapshot({
    ...validated,
    installationId,
    archive: {
      complete,
      directory: archiveDir,
      markdown: archiveMarkdown,
      json: archiveJson,
      latestMarkdown: complete ? latestMarkdown : null,
      latestJson: complete ? latestJson : null,
      reportMarkdown,
      reportJson,
    },
  });
  const markdown = renderSnapshotMarkdown(withArchive);
  const json = snapshotToJsonText(withArchive);

  atomicWriteFile(archiveMarkdown, markdown, { mode: 0o600 });
  atomicWriteFile(archiveJson, json, { mode: 0o600 });
  atomicWriteFile(reportMarkdown, markdown);
  atomicWriteFile(reportJson, json);

  return {
    complete,
    snapshot: withArchive,
    markdown,
    json,
    archiveMarkdown,
    archiveJson,
    reportMarkdown,
    reportJson,
    latestMarkdown: complete ? latestMarkdown : null,
    latestJson: complete ? latestJson : null,
  };
}

export function readArchivedSnapshot(file: string): InventorySnapshot {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return validateSnapshot(parsed);
}
