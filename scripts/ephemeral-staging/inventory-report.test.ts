import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveHostLayout } from "./host-layout.ts";
import {
  appendJournalEntry,
  assertNoSecrets,
  createEmptyInventory,
  loadLaptopInventoryCopy,
  loadServerInventory,
  readJournal,
  REPOSITORY,
  REPOSITORY_ID,
  saveLaptopInventoryCopy,
  saveServerInventory,
  validateInstallationInventory,
  type InstallationAsset,
  type InstallationInventory,
} from "./installation-inventory.ts";
import {
  computeTotals,
  readArchivedSnapshot,
  renderSnapshotMarkdown,
  snapshotToJson,
  snapshotToJsonText,
  validateSnapshot,
  writeInventoryReport,
  type InventorySnapshot,
} from "./inventory-report.ts";

function tempRoot(): string {
  return mkdtempSync(path.join(tmpdir(), "gemastik-inventory-report-"));
}

function makeAsset(
  overrides: Partial<InstallationAsset> & Pick<InstallationAsset, "id" | "name">,
): InstallationAsset {
  const defaults: InstallationAsset = {
    id: overrides.id,
    kind: "file",
    scope: "server",
    name: overrides.name,
    location: `/home/faishal/.gemastik/${overrides.id}`,
    owner: "faishal",
    ownership: "project-exclusive",
    function: "Fungsi aset",
    consumers: "both",
    label: "inst-1",
    installationId: "inst-1",
    sizeBytes: 1024,
    checksum: null,
    status: "active",
    state: "present",
    verification: "Diperiksa",
    cleanupAction: "Hapus saat proyek selesai",
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    lastUsedAt: "2026-12-31T00:00:00.000Z",
    lastVerifiedAt: "2026-12-31T00:00:00.000Z",
  };
  return { ...defaults, ...overrides };
}

function makeInventory(installationId = "inst-1"): InstallationInventory {
  return {
    ...createEmptyInventory({
      installationId,
      host: { hostname: "ai-server", uid: 1004, user: "faishal" },
      createdAt: "2026-12-31T00:00:00.000Z",
      releaseSha: "abc123def456",
    }),
    assets: [
      makeAsset({ id: "a1", name: "gemastik-supervisor.service", kind: "systemd-unit" }),
      makeAsset({
        id: "a2",
        name: "cache-model",
        ownership: "shared",
        consumers: "nightly",
        sizeBytes: 2048,
      }),
    ],
  };
}

function makeSnapshot(complete = true): InventorySnapshot {
  const assets: InstallationAsset[] = [
    makeAsset({
      id: "active-1",
      name: "gemastik-supervisor.service",
      kind: "systemd-unit",
      location: "/home/faishal/.config/systemd/user/gemastik-supervisor.service",
      consumers: "both",
      sizeBytes: 0,
      verification: "systemctl --user is-active",
      lastUsedAt: "2026-12-31T10:00:00.000Z",
    }),
    makeAsset({
      id: "shared-1",
      name: "model-cache",
      kind: "cache",
      location: "/mnt/model-storage/ci-cache",
      owner: "administrator",
      ownership: "shared",
      consumers: "nightly",
      sizeBytes: 25 * 1024 * 1024 * 1024,
      status: "active",
      cleanupAction: "Pertahankan",
    }),
    makeAsset({
      id: "retained-1",
      name: "backup-2026-12-31",
      kind: "backup",
      location: "/home/faishal/.gemastik/backups/2026-12-31",
      status: "retained",
      consumers: "nightly",
      sizeBytes: 3 * 1024 * 1024,
      verification: "checksum cocok",
    }),
    makeAsset({
      id: "legacy-1",
      name: "/opt/gemastik-ephemeral",
      kind: "legacy-path",
      location: "/opt/gemastik-ephemeral",
      owner: "administrator",
      ownership: "out-of-scope",
      consumers: "none",
      status: "active",
      cleanupAction: "Tindakan administrator",
      verification: "pemeriksaan baca-saja",
    }),
    makeAsset({
      id: "unknown-1",
      name: "mystery",
      location: "/home/faishal/.gemastik/logs/mystery.log",
      ownership: "unknown",
      status: "unknown",
      consumers: "none",
      cleanupAction: "Verifikasi dulu",
    }),
  ];
  return {
    schemaVersion: 1,
    kind: "gemastik-inventory-snapshot",
    generatedAt: "2026-12-31T12:00:00.000Z",
    host: "ai-server",
    installationId: "inst-1",
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    releaseSha: "abc123def456",
    scopes: [
      { scope: "server", status: "complete", reason: null, checkedAt: "2026-12-31T12:00:00.000Z" },
      { scope: "docker", status: "complete", reason: null, checkedAt: "2026-12-31T12:00:00.000Z" },
      {
        scope: "github",
        status: complete ? "complete" : "incomplete",
        reason: complete ? null : "gh belum login",
        checkedAt: "2026-12-31T12:00:00.000Z",
      },
    ],
    assets,
    changes: [
      {
        assetId: "shared-1",
        name: "model-cache",
        change: "shared",
        from: "project-exclusive",
        to: "shared",
        verification: "dipakai bersama",
        sizeDeltaBytes: 1024,
      },
    ],
    remainingWork: [
      {
        name: "mystery",
        location: "/home/faishal/.gemastik/logs/mystery.log",
        ownership: "unknown",
        risk: "Kepemilikan belum terbukti",
        owner: "faishal",
        nextAction: "Verifikasi pemilik",
        due: null,
      },
    ],
    accessRecords: [
      {
        name: "GitHub App preview",
        identity: "app:gemastik-preview",
        expiresAt: "2027-01-31",
        scope: "github",
      },
    ],
    operationalGuide: [],
    totals: computeTotals(assets),
  };
}

void test("host-layout: path kanonis, validasi absolut, tolak traversal dan root tumpang tindih", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const runtime = path.join(root, "run-user");
    const layout = resolveHostLayout({
      home,
      xdgRuntimeDir: runtime,
      xdgConfigHome: path.join(home, ".config"),
      uid: 1004,
    });
    assert.equal(layout.installRoot, path.join(home, ".gemastik"));
    assert.equal(layout.bin, path.join(home, ".gemastik", "bin"));
    assert.equal(layout.releases, path.join(home, ".gemastik", "releases"));
    assert.equal(layout.current, path.join(home, ".gemastik", "current"));
    assert.equal(layout.config, path.join(home, ".gemastik", "config"));
    assert.equal(layout.secrets.nightly, path.join(home, ".gemastik", "secrets", "nightly"));
    assert.equal(layout.secrets.preview, path.join(home, ".gemastik", "secrets", "preview"));
    assert.equal(layout.secrets.tls, path.join(home, ".gemastik", "secrets", "tls"));
    assert.equal(layout.state, path.join(home, ".gemastik", "state"));
    assert.equal(layout.runs, path.join(home, ".gemastik", "runs"));
    assert.equal(layout.images, path.join(home, ".gemastik", "images"));
    assert.equal(layout.cache, path.join(home, ".gemastik", "cache"));
    assert.equal(layout.logs, path.join(home, ".gemastik", "logs"));
    assert.equal(layout.backups, path.join(home, ".gemastik", "backups"));
    assert.equal(layout.systemdUser, path.join(home, ".config", "systemd", "user"));
    assert.equal(layout.runtimeRoot, path.join(runtime, "gemastik"));
    assert.equal(layout.laptopReportsRoot, path.join(home, ".gemastik-reports"));
    assert.equal(layout.laptopTls, path.join(home, ".gemastik-preview", "tls"));
    assert.equal(
      layout.installationFile,
      path.join(home, ".gemastik", "state", "installation.json"),
    );
    assert.equal(
      layout.journalFile("inst-1"),
      path.join(home, ".gemastik-reports", "inst-1", "journal.jsonl"),
    );
    for (const value of Object.values(layout)) {
      if (typeof value === "string") assert.ok(path.isAbsolute(value));
    }
    assert.throws(() => resolveHostLayout({ home: "relatif/home" }), /absolut/);
    assert.throws(() => resolveHostLayout({ home: `${home}/../escape` }), /\.\./);
    assert.throws(
      () => resolveHostLayout({ home, xdgRuntimeDir: path.join(home, ".gemastik") }),
      /terpisah/,
    );
    assert.throws(() => layout.installationReportDir("../keluar"), /ID instalasi/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("installation-inventory: simpan/load atomik, salinan laptop, jurnal append-only, sanitasi rahasia", () => {
  const root = tempRoot();
  try {
    const home = path.join(root, "home");
    const layout = resolveHostLayout({
      home,
      xdgRuntimeDir: path.join(root, "run"),
      xdgConfigHome: path.join(home, ".config"),
    });
    const inventory = makeInventory();
    saveServerInventory(layout, inventory);
    assert.ok(existsSync(layout.installationFile));
    const loaded = loadServerInventory(layout);
    assert.deepEqual(loaded, inventory);

    const copyPath = saveLaptopInventoryCopy(layout, inventory);
    assert.equal(copyPath, layout.installationInventoryFile("inst-1"));
    const copy = loadLaptopInventoryCopy(layout, "inst-1");
    assert.deepEqual(copy, inventory);

    appendJournalEntry(layout, "inst-1", {
      schemaVersion: 1,
      installationId: "inst-1",
      phase: "intent",
      actionId: "act-1",
      kind: "remove-path",
      target: "/home/faishal/.gemastik/logs",
      at: "2026-12-31T12:00:00.000Z",
    });
    appendJournalEntry(layout, "inst-1", {
      schemaVersion: 1,
      installationId: "inst-1",
      planDigest: "abc",
      phase: "result",
      actionId: "act-1",
      status: "ok",
      changed: true,
      at: "2026-12-31T12:00:01.000Z",
    });
    const journal = readJournal(layout, "inst-1");
    assert.equal(journal.length, 2);
    assert.equal(journal[0]?.phase, "intent");
    assert.equal(journal[1]?.changed, true);
    const journalRaw = readFileSync(layout.journalFile("inst-1"), "utf8");
    assert.equal(journalRaw.split("\n").filter(Boolean).length, 2);

    // Token di kunci inventaris ditolak.
    const baseAsset = inventory.assets[0];
    assert.ok(baseAsset);
    const withSecretKey: unknown = { ...inventory, token: "rahasia" };
    assert.throws(() => validateInstallationInventory(withSecretKey), /rahasia/i);
    const withSecretAsset: unknown = {
      ...inventory,
      assets: [{ ...baseAsset, password: "jangan-disimpan" }],
    };
    assert.throws(() => validateInstallationInventory(withSecretAsset), /rahasia/i);
    // Blok private key ditolak baik di kunci maupun nilai.
    const withPrivateKey = makeInventory();
    const privateBase = withPrivateKey.assets[0];
    assert.ok(privateBase);
    withPrivateKey.assets = [
      {
        ...privateBase,
        verification: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
      },
    ];
    assert.throws(() => {
      saveServerInventory(layout, withPrivateKey);
    }, /private key/i);
    const secretJournal: unknown = {
      schemaVersion: 1,
      installationId: "inst-1",
      phase: "note",
      authorization: "Bearer rahasia",
      at: "2026-12-31T12:00:02.000Z",
    };
    assert.throws(() => {
      assertNoSecrets(secretJournal, "jurnal");
    }, /rahasia/i);
    assert.equal(readJournal(layout, "inst-1").length, 2);

    const badVersion: unknown = { ...inventory, schemaVersion: 2 };
    writeFileSync(layout.installationFile, JSON.stringify(badVersion));
    assert.throws(() => loadServerInventory(layout), /Versi skema/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("inventory-report: markdown dan JSON konsisten, memuat bagian dan kolom wajib", () => {
  const snapshot = makeSnapshot(true);
  const markdown = renderSnapshotMarkdown(snapshot);
  for (const section of [
    "## Masih dipakai",
    "## Disimpan untuk digunakan kembali",
    "## Perubahan sejak inventaris awal",
    "## Sisa pekerjaan",
    "## Panduan operasional",
  ]) {
    assert.ok(markdown.includes(section), section);
  }
  assert.ok(markdown.includes("2026-12-31T12:00:00.000Z"));
  assert.ok(markdown.includes("ai-server"));
  assert.ok(markdown.includes("inst-1"));
  assert.ok(markdown.includes(REPOSITORY));
  assert.ok(markdown.includes(String(REPOSITORY_ID)));
  assert.ok(markdown.includes("abc123def456"));
  assert.ok(markdown.includes("server=complete"));
  assert.ok(markdown.includes("github=complete"));
  assert.ok(markdown.includes("gemastik-supervisor.service"));
  assert.ok(markdown.includes("/home/faishal/.config/systemd/user/gemastik-supervisor.service"));
  assert.ok(markdown.includes("systemctl --user is-active"));
  assert.ok(markdown.includes("nightly dan preview"));
  assert.ok(markdown.includes("3.0 MiB"));
  assert.ok(markdown.includes("retained / present"));
  assert.ok(markdown.includes("eksklusif"));
  assert.ok(markdown.includes("bersama"));
  assert.ok(markdown.includes("di luar scope"));
  assert.ok(markdown.includes("Tindakan administrator"));
  assert.ok(markdown.includes("model-cache"));
  assert.ok(!markdown.includes("Tidak ada perubahan"));
  assert.ok(markdown.includes("dipakai bersama"));
  assert.ok(markdown.includes("app:gemastik-preview"));
  assert.ok(markdown.includes("2027-01-31"));
  assert.ok(!markdown.includes("BEGIN PRIVATE KEY"));

  const parsedJson: unknown = JSON.parse(snapshotToJsonText(snapshot));
  const json = validateSnapshot(parsedJson);
  assert.equal(json.schemaVersion, 1);
  assert.equal(json.installationId, "inst-1");
  assert.equal(json.repository, REPOSITORY);
  assert.equal(json.repositoryId, REPOSITORY_ID);
  assert.equal(json.totals.assetCount, snapshot.assets.length);
  assert.equal(json.totals.retainedCount, 1);
  assert.deepEqual(snapshotToJson(snapshot).totals, computeTotals(snapshot.assets));
  assert.equal(json.changes[0]?.change, "shared");
});

void test("inventory-report: latest lengkap, arsip bertanggal, parsial tidak menimpa latest, arsip terbaca offline", () => {
  const root = tempRoot();
  try {
    const archiveRoot = path.join(root, "reports");
    const archiveDir = path.join(archiveRoot, "inst-1");
    const reportDir = path.join(root, "evidence");
    const complete = writeInventoryReport({
      snapshot: makeSnapshot(true),
      reportDir,
      archiveDir,
      archiveRoot,
    });
    assert.equal(complete.complete, true);
    assert.ok(existsSync(path.join(reportDir, "latest.md")));
    assert.ok(existsSync(path.join(reportDir, "latest.json")));
    assert.equal(complete.reportMarkdown, path.join(reportDir, "latest.md"));
    assert.ok(existsSync(complete.archiveMarkdown));
    assert.ok(existsSync(complete.archiveJson));
    assert.ok(complete.archiveMarkdown.startsWith(archiveDir));
    const latestMarkdownBefore = readFileSync(path.join(reportDir, "latest.md"), "utf8");
    const latestJsonBefore = readFileSync(path.join(reportDir, "latest.json"), "utf8");
    assert.ok(latestMarkdownBefore.includes(complete.archiveMarkdown));
    assert.equal(latestMarkdownBefore, complete.markdown);
    assert.equal(latestJsonBefore, complete.json);

    const partialSnapshot = makeSnapshot(false);
    partialSnapshot.generatedAt = "2026-12-31T13:00:00.000Z";
    const partial = writeInventoryReport({
      snapshot: partialSnapshot,
      reportDir,
      archiveDir,
      archiveRoot,
    });
    assert.equal(partial.complete, false);
    assert.equal(partial.latestMarkdown, null);
    assert.equal(readFileSync(path.join(reportDir, "latest.md"), "utf8"), latestMarkdownBefore);
    assert.equal(readFileSync(path.join(reportDir, "latest.json"), "utf8"), latestJsonBefore);
    assert.ok(partial.reportMarkdown.endsWith(".partial.md"));
    assert.ok(partial.reportJson.endsWith(".partial.json"));
    assert.ok(existsSync(partial.reportMarkdown));
    assert.ok(existsSync(partial.reportJson));
    assert.ok(partial.markdown.includes("belum lengkap"));
    assert.ok(partial.markdown.includes("gh belum login"));
    assert.ok(!existsSync(path.join(reportDir, "latest.md.tmp")));
    assert.ok(partial.archiveMarkdown.startsWith(archiveDir));
    assert.notEqual(partial.archiveMarkdown, complete.archiveMarkdown);

    // Offline: arsip JSON dapat dirender ulang menjadi Markdown yang sama tanpa host.
    const archived = readArchivedSnapshot(complete.archiveJson);
    assert.equal(renderSnapshotMarkdown(archived), readFileSync(complete.archiveMarkdown, "utf8"));
    const partialArchived = readArchivedSnapshot(partial.archiveJson);
    assert.equal(
      renderSnapshotMarkdown(partialArchived),
      readFileSync(partial.archiveMarkdown, "utf8"),
    );
    assert.equal(snapshotToJson(archived).archive?.directory, archiveDir);

    // Snapshot dengan rahasia ditolak sebelum menulis.
    const secretSnapshot = makeSnapshot(true);
    secretSnapshot.operationalGuide = ["-----BEGIN OPENSSH PRIVATE KEY-----\nabc"];
    assert.throws(
      () =>
        writeInventoryReport({
          snapshot: secretSnapshot,
          reportDir,
          archiveDir,
          archiveRoot,
        }),
      /private key/i,
    );
    assert.equal(readFileSync(path.join(reportDir, "latest.md"), "utf8"), latestMarkdownBefore);
    const baseAccessRecord = makeSnapshot(true).accessRecords[0];
    assert.ok(baseAccessRecord);
    const rawSecretSnapshot: unknown = {
      ...makeSnapshot(true),
      accessRecords: [{ ...baseAccessRecord, secret: "abc" }],
    };
    assert.throws(() => validateSnapshot(rawSecretSnapshot), /rahasia/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
