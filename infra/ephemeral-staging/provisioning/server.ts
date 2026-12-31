import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { fail, isRecord } from "../scripts/lib/contracts.ts";
import {
  APP_CONTRACT,
  loadConfig,
  requireApp,
  selectProfile,
  validateConfig,
  validateSelectedConfig,
} from "./config.ts";
import type { ProvisioningApp, SelectedConfig } from "./config.ts";
import { buildManifest, manifestActionUrl } from "./manifest.ts";
import { createStateStore } from "./state.ts";
import type { StateStore } from "./state.ts";
import {
  DEFAULT_API_URL,
  DEFAULT_GITHUB_URL,
  exchangeManifestCode,
  verifyInstallation,
} from "./github.ts";
import type { ExchangedManifest, FetchImpl, VerifiedInstallation } from "./github.ts";
import { runGhCommand, storeAppCredentials } from "./gh.ts";
import type { RunGh, WrittenCredential } from "./gh.ts";
import type { StoreHostVerifier } from "./host-store.ts";

const LOOPBACK_HOST = "127.0.0.1";
const MAX_STATE_TTL_MS = 60 * 60 * 1000;

export type ProvisioningStatus = "pending" | "registered" | "done" | "pending-host" | "error";

interface ServerConfig extends SelectedConfig {
  readonly githubBaseUrl: string;
}

export interface ProvisioningRecord {
  readonly app: ProvisioningApp;
  status: ProvisioningStatus;
  appId: number | null;
  slug: string | null;
  permissions: Record<string, unknown> | null;
  privateKey: Buffer | null;
  installationId: number | null;
  repositoryId: number | null;
  verifiedRepository: string | null;
  written: WrittenCredential[];
  hostInstall: { readonly keyPath: string; readonly metadataPath: string } | null;
  error: string | null;
}

export interface ProvisioningServerOptions {
  readonly config?: unknown;
  readonly profile?: unknown;
  readonly port?: unknown;
  readonly apiUrl?: unknown;
  readonly githubBaseUrl?: unknown;
  readonly stateTtlMs?: unknown;
  readonly fetchImpl?: FetchImpl;
  readonly runGh?: RunGh;
  readonly storeHostVerifier?: StoreHostVerifier;
  readonly logger?: (message: string) => void;
  readonly now?: () => number;
  readonly randomBytesImpl?: (size: number) => Buffer;
}

interface ValidatedServerOptions {
  readonly port: number;
  readonly apiUrl: unknown;
  readonly githubBaseUrl: string;
  readonly ttlMs: number;
}

export interface ProvisioningServer {
  readonly server: Server;
  readonly port: number;
  readonly url: string;
  readonly config: ServerConfig;
  readonly stateStore: StateStore;
  readonly records: ProvisioningRecord[];
  readonly completion: Promise<void>;
  close(): Promise<void>;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\r/g, "&#13;")
    .replace(/\n/g, "&#10;");
}

function safeErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(/\s+/g, " ")
    .slice(0, 300);
}

function joinLines(parts: readonly string[]): string {
  let result = "";
  for (const part of parts) result += part + "\n";
  return result.slice(0, -1);
}

const PAGE_STYLE = joinLines([
  "body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1f2328}",
  "form{margin:1.25rem 0}button{font:inherit;padding:.55rem 1rem;cursor:pointer}",
  "code{background:#f6f8fa;padding:.1rem .3rem;border-radius:4px}",
  "li{margin:.35rem 0}.ok{color:#1a7f37}.warn{color:#9a6700}.err{color:#cf222e}",
]);

function page(title: string, body: string): string {
  return joinLines([
    "<!doctype html>",
    '<html lang="id">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>" + escapeHtml(title) + "</title>",
    "<style>",
    PAGE_STYLE,
    "</style>",
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
  ]);
}

function sendHtml(
  response: ServerResponse,
  status: number,
  html: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    ...extraHeaders,
  };
  response.writeHead(status, headers);
  response.end(html);
}

function pageHeaders(cspFormAction = "'self'"): Record<string, string> {
  return {
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${cspFormAction}; base-uri 'none'; frame-ancestors 'none'`,
  };
}

function statusLabel(status: ProvisioningStatus): string {
  switch (status) {
    case "pending":
      return "belum didaftarkan";
    case "registered":
      return "sudah dibuat, menunggu instalasi diverifikasi";
    case "done":
      return "selesai";
    case "pending-host":
      return "pending pemasangan host";
    case "error":
      return "gagal (tidak ada secret yang disimpan)";
    default:
      return status;
  }
}

function isTerminalStatus(status: ProvisioningStatus): boolean {
  return status === "done" || status === "pending-host";
}

function renderHome(records: readonly ProvisioningRecord[], config: ServerConfig): string {
  const items = records
    .map((record) => {
      const app = record.app;
      let action: string;
      if (record.status === "pending") {
        action =
          '<a href="/register/' +
          encodeURIComponent(app.id) +
          '">Daftarkan ' +
          escapeHtml(app.name) +
          "</a>";
      } else if (record.status === "registered") {
        action =
          '<a href="/install/' +
          encodeURIComponent(app.id) +
          '">Lanjutkan instalasi ' +
          escapeHtml(app.name) +
          "</a>";
      } else if (record.status === "done") {
        action = '<span class="ok">Selesai</span>';
      } else if (record.status === "pending-host") {
        action = '<span class="warn">pending pemasangan host</span>';
      } else {
        action = '<span class="err">Gagal</span>';
      }
      const storage = app.hostOnly
        ? record.status === "done"
          ? " Kunci privat disimpan hanya di host supervisor."
          : " Kunci privat tidak disimpan di GitHub Actions. Kanal penyimpanan kunci host yang teruji belum tersedia; status pemasangan host: pending pemasangan host."
        : "";
      return (
        "<li><strong>" +
        escapeHtml(app.name) +
        "</strong> — " +
        escapeHtml(statusLabel(record.status)) +
        escapeHtml(storage) +
        "<br>" +
        action +
        "</li>"
      );
    })
    .join("\n");
  return page(
    "Provisioning GitHub App profil " + config.profile,
    joinLines([
      "<h1>Provisioning lima GitHub App profil " + escapeHtml(config.profile) + "</h1>",
      "<p>Organisasi: <code>" +
        escapeHtml(config.organization) +
        "</code>. Satu target publik: <code>" +
        escapeHtml(config.repository.fullName) +
        "</code>.</p>",
      "<p>Variabel dan secret environment ditulis hanya ke repo target <code>" +
        escapeHtml(config.settingsRepository) +
        "</code>. Setiap App wajib dipasang dengan <strong>Only select repositories</strong> tepat pada repo tersebut dan setiap Environment wajib memiliki tepat satu kebijakan branch <code>main</code> tanpa tag atau all/protected branches. App lama tidak diadopsi atau dihapus; provisioning memakai nama App unik baru. App verifier bersifat host-only: kunci privatnya tidak pernah ditampilkan, disimpan, atau ditulis ke environment GitHub Actions.</p>",
      "<ul>",
      items,
      "</ul>",
    ]),
  );
}

function renderRegister(
  record: ProvisioningRecord,
  config: ServerConfig,
  state: string,
  port: number,
): string {
  const redirectUrl = `http://${LOOPBACK_HOST}:${String(port)}/callback`;
  const manifest = buildManifest({
    app: record.app,
    homepageUrl: config.homepageUrl,
    redirectUrl,
  });
  const action = manifestActionUrl({ organization: config.organization, state });
  const manifestJson = JSON.stringify(manifest);
  const storageNote = record.app.hostOnly
    ? "App ini host-only: kunci privat hanya diproses di memori untuk verifikasi lalu dihapus, tanpa ditampilkan atau disimpan plaintext."
    : "Kunci privat hanya berada di memori proses sampai variabel dan secret environment tertulis.";
  return page(
    "Daftarkan " + record.app.name,
    joinLines([
      "<h1>Daftarkan " + escapeHtml(record.app.name) + "</h1>",
      "<p>Profil: <code>" +
        escapeHtml(config.profile) +
        "</code>. Tekan tombol di bawah untuk mengirim <strong>POST manifest resmi</strong> ke GitHub organisasi <code>" +
        escapeHtml(config.organization) +
        "</code>. Pastikan nama App tidak diubah dan halaman konfirmasi GitHub menampilkan nama <code>" +
        escapeHtml(record.app.name) +
        "</code>.</p>",
      "<p>Repo target instalasi: <code>" +
        escapeHtml(record.app.repository.fullName) +
        "</code> (publik). " +
        escapeHtml(storageNote) +
        "</p>",
      '<form method="post" action="' + escapeHtml(action) + '" autocomplete="off">',
      '<input type="hidden" name="manifest" value="' + escapeHtml(manifestJson) + '">',
      '<button type="submit">Buka GitHub dan buat GitHub App</button>',
      "</form>",
      "<p>Jangan muat ulang halaman ini setelah melanjutkan; state CSRF hanya berlaku sekali.</p>",
    ]),
  );
}

function renderInstall(
  record: ProvisioningRecord,
  config: ServerConfig,
  hostStoreAvailable: boolean,
): string {
  const app = record.app;
  const installUrl = `${config.githubBaseUrl.replace(/\/+$/, "")}/apps/${encodeURIComponent(record.slug ?? "")}/installations/new`;
  const verifyNote = app.hostOnly
    ? hostStoreAvailable
      ? "App verifier bersifat host-only. Kunci privat tidak akan ditampilkan, disimpan, atau ditulis ke environment GitHub Actions; setelah verifikasi instalasi, kunci dikirim aman ke storage host supervisor lalu dihapus dari memori."
      : "App verifier bersifat host-only. Kunci privat tidak akan ditampilkan, disimpan, atau ditulis ke environment GitHub Actions; kunci hanya dipakai di memori untuk verifikasi instalasi lalu dihapus. Karena belum ada kanal penyimpanan kunci host yang teruji, status pemasangan host akan tetap pending dan bukan sukses provisioning."
    : "Verifikasi instalasi dan gate API read-only kebijakan branch tiap Environment dilakukan sebelum penulisan. Variabel dan secret environment ditulis ke repo target setelah semua verifikasi gagal-lolos (fail-closed). Kunci privat tidak pernah dicetak atau ditulis ke berkas.";
  const verifyLabel = app.hostOnly
    ? hostStoreAvailable
      ? "Verifikasi instalasi lalu simpan kredensial ke host"
      : "Verifikasi instalasi lalu hapus kunci dari memori"
    : "Verifikasi instalasi lalu simpan variabel dan secret";
  return page(
    "Instal " + app.name,
    joinLines([
      "<h1>Instal " + escapeHtml(app.name) + "</h1>",
      "<p>App sudah dibuat dengan ID <code>" +
        String(record.appId) +
        "</code> (slug <code>" +
        escapeHtml(record.slug) +
        "</code>). Kunci privat hanya disimpan sementara di memori proses ini.</p>",
      "<ol>",
      '<li>Buka <a href="' +
        escapeHtml(installUrl) +
        '" target="_blank" rel="noopener noreferrer">halaman instalasi GitHub App</a>.</li>',
      "<li>Pilih organisasi <code>" + escapeHtml(config.organization) + "</code>.</li>",
      "<li>Pilih <strong>Only select repositories</strong>, lalu pilih tepat satu repo: <code>" +
        escapeHtml(app.repository.fullName) +
        "</code> (publik).</li>",
      "<li>Klik <strong>Install</strong>, lalu kembali ke halaman loopback ini.</li>",
      "</ol>",
      "<p>Verifikasi API akan memastikan <code>repository_selection</code> bernilai <code>selected</code>, ID repo, nama repo, App, dan ID instalasi cocok dengan target profil <code>" +
        escapeHtml(config.profile) +
        "</code>.</p>",
      "<p>" + escapeHtml(verifyNote) + "</p>",
      '<form method="post" action="/verify/' + encodeURIComponent(app.id) + '">',
      '<button type="submit">' + escapeHtml(verifyLabel) + "</button>",
      "</form>",
      '<p><a href="/">Kembali ke daftar</a></p>',
    ]),
  );
}

function renderDone(
  record: ProvisioningRecord,
  config: ServerConfig,
  allTerminal: boolean,
  anyPendingHost: boolean,
): string {
  const written = record.written;
  const summary = written
    .map(
      (entry) =>
        "<li><code>" +
        escapeHtml(entry.name) +
        "</code> (" +
        escapeHtml(entry.kind) +
        ") → environment <code>" +
        escapeHtml(entry.environment) +
        "</code></li>",
    )
    .join("\n");
  const hostInstalled = record.app.hostOnly && record.status === "done";
  const hostOnlyNote = record.app.hostOnly
    ? hostInstalled
      ? "<p>App verifier host-only: tidak ada variabel atau secret yang ditulis ke environment GitHub Actions. Kredensial disimpan aman di host supervisor dan kunci privat sudah dihapus dari memori proses ini tanpa pernah ditampilkan.</p>"
      : "<p>App verifier host-only: tidak ada variabel atau secret yang ditulis ke environment GitHub Actions. Kunci privat sudah dihapus dari memori proses ini dan tidak pernah ditampilkan atau disimpan plaintext. Belum ada kanal penyimpanan kunci host yang teruji, sehingga status pemasangan host tetap <strong>pending pemasangan host</strong> dan provisioning belum lengkap.</p>"
    : joinLines([
        "<p>Kredensial berikut telah ditulis ke repo <code>" +
          escapeHtml(config.settingsRepository) +
          "</code> tanpa mencetak atau menyimpan kunci privat dalam bentuk plaintext:</p>",
        "<ul>",
        summary,
        "</ul>",
      ]);
  let finished: string;
  if (allTerminal && anyPendingHost) {
    finished =
      '<p class="warn"><strong>Verifikasi API selesai untuk App yang memakai kredensial GitHub; verifier host-only masih pending pemasangan host. Provisioning belum lengkap dan belum dinyatakan siap produksi.</strong> Tutup halaman ini atau hentikan proses tool.</p>';
  } else if (allTerminal) {
    finished =
      '<p class="ok"><strong>Kelima GitHub App selesai diprovisioning.</strong> Tutup halaman ini atau hentikan proses tool.</p>';
  } else {
    finished = '<p><a href="/">Lanjutkan ke App berikutnya</a></p>';
  }
  const heading =
    record.app.hostOnly && !hostInstalled
      ? '<h1 class="warn">Pending pemasangan host: ' + escapeHtml(record.app.name) + "</h1>"
      : '<h1 class="ok">Selesai: ' + escapeHtml(record.app.name) + "</h1>";
  const title =
    record.app.hostOnly && !hostInstalled
      ? "Pending pemasangan host: " + record.app.name
      : "Selesai: " + record.app.name;
  return page(
    title,
    joinLines([
      heading,
      "<p>Profil <code>" +
        escapeHtml(config.profile) +
        "</code>. Instalasi <code>" +
        String(record.installationId) +
        "</code> terverifikasi hanya untuk repo <code>" +
        escapeHtml(record.verifiedRepository) +
        "</code> (ID <code>" +
        String(record.repositoryId ?? "tidak diketahui") +
        "</code>).</p>",
      hostOnlyNote,
      finished,
    ]),
  );
}

function renderError(_status: number, title: string, message: string): string {
  return page(
    title,
    joinLines([
      '<h1 class="err">' + escapeHtml(title) + "</h1>",
      "<p>" + escapeHtml(message) + "</p>",
      '<p><a href="/">Kembali ke daftar</a></p>',
    ]),
  );
}

function singleQueryParameter(searchParams: URLSearchParams, name: string): string | null {
  const values = searchParams.getAll(name);
  if (values.length !== 1) return null;
  return values[0] ?? null;
}

function validateServerOptions(
  config: unknown,
  options: ProvisioningServerOptions,
): ValidatedServerOptions {
  if (!isRecord(config)) fail("Konfigurasi server wajib tersedia");
  const rawPort = options.port ?? 0;
  if (
    typeof rawPort !== "number" ||
    !Number.isSafeInteger(rawPort) ||
    rawPort < 0 ||
    rawPort > 65535
  ) {
    fail("Port loopback tidak valid");
  }
  const apiUrl = options.apiUrl ?? DEFAULT_API_URL;
  const rawGithubBaseUrl = options.githubBaseUrl ?? DEFAULT_GITHUB_URL;
  if (typeof rawGithubBaseUrl !== "string") fail("githubBaseUrl tidak valid");
  const githubBaseUrl = rawGithubBaseUrl.replace(/\/+$/, "");
  let parsedGithub: URL;
  try {
    parsedGithub = new URL(githubBaseUrl);
  } catch {
    fail("githubBaseUrl tidak valid");
  }
  if (
    parsedGithub.protocol !== "https:" &&
    parsedGithub.hostname !== "127.0.0.1" &&
    parsedGithub.hostname !== "localhost"
  ) {
    fail("githubBaseUrl wajib HTTPS atau loopback");
  }
  const rawTtlMs = options.stateTtlMs ?? MAX_STATE_TTL_MS;
  if (
    typeof rawTtlMs !== "number" ||
    !Number.isSafeInteger(rawTtlMs) ||
    rawTtlMs <= 0 ||
    rawTtlMs > MAX_STATE_TTL_MS
  ) {
    fail("TTL state tidak valid");
  }
  return { port: rawPort, apiUrl, githubBaseUrl, ttlMs: rawTtlMs };
}

function resolveServerConfig(options: ProvisioningServerOptions): SelectedConfig {
  if (options.config === undefined) {
    return loadConfig(options.profile ?? "acceptance");
  }
  if (isRecord(options.config) && isRecord(options.config["profiles"])) {
    const full = validateConfig(options.config);
    return selectProfile(full, options.profile ?? "acceptance");
  }
  return validateSelectedConfig(options.config);
}

export async function startProvisioningServer(
  options: ProvisioningServerOptions = {},
): Promise<ProvisioningServer> {
  const validatedConfig = resolveServerConfig(options);
  if (validatedConfig.organization !== "gemastik2026") {
    fail("Organisasi server di luar scope");
  }
  const rawServerApps: unknown = validatedConfig.apps;
  if (!Array.isArray(rawServerApps) || rawServerApps.length !== APP_CONTRACT.length) {
    fail(`Server provisioning wajib memuat ${String(APP_CONTRACT.length)} App`);
  }
  if (
    validatedConfig.settingsRepository.toLowerCase() !==
    validatedConfig.repository.fullName.toLowerCase()
  ) {
    fail("Target server harus satu repo publik dengan settingsRepository yang sama");
  }
  for (const app of validatedConfig.apps) {
    if (
      app.repository.fullName.toLowerCase() !== validatedConfig.repository.fullName.toLowerCase()
    ) {
      fail("Target App tidak boleh berbeda dari target profil");
    }
  }
  const {
    port: requestedPort,
    apiUrl,
    githubBaseUrl,
    ttlMs,
  } = validateServerOptions(validatedConfig, options);
  const config: ServerConfig = Object.freeze({ ...validatedConfig, githubBaseUrl });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    fail("fetchImpl tidak tersedia");
  }
  const runGh = options.runGh ?? runGhCommand;
  const storeHostVerifier = options.storeHostVerifier;
  const logger =
    options.logger ??
    ((message: string): void => {
      process.stdout.write(`${message}\n`);
    });
  const now = options.now ?? (() => Date.now());
  const randomBytesImpl = options.randomBytesImpl ?? randomBytes;
  const stateStore = createStateStore({ ttlMs, now, randomBytesImpl });
  let port = requestedPort;

  const records: ProvisioningRecord[] = config.apps.map((app): ProvisioningRecord => ({
    app,
    status: "pending",
    appId: null,
    slug: null,
    permissions: null,
    privateKey: null,
    installationId: null,
    repositoryId: null,
    verifiedRepository: null,
    written: [],
    hostInstall: null,
    error: null,
  }));
  const byId = new Map(records.map((record) => [record.app.id, record]));
  let resolveCompletion: (() => void) | undefined;
  let completionResolved = false;
  const completion = new Promise<void>((resolve) => {
    resolveCompletion = resolve;
  });
  function checkCompletion(): boolean {
    if (completionResolved) return false;
    if (records.every((record) => isTerminalStatus(record.status))) {
      completionResolved = true;
      if (resolveCompletion) resolveCompletion();
      return true;
    }
    return false;
  }

  async function handleCallback(url: URL, response: ServerResponse): Promise<void> {
    const state = singleQueryParameter(url.searchParams, "state");
    const code = singleQueryParameter(url.searchParams, "code");
    if (state === null) {
      sendHtml(
        response,
        403,
        renderError(403, "State CSRF tidak valid", "Permintaan callback ditolak."),
        pageHeaders(),
      );
      return;
    }
    let appId: string;
    try {
      appId = stateStore.consume(state);
    } catch (error) {
      logger(`[provisioning] callback ditolak: ${safeErrorText(error)}`);
      sendHtml(
        response,
        403,
        renderError(403, "State CSRF tidak valid", safeErrorText(error)),
        pageHeaders(),
      );
      return;
    }
    const record = byId.get(appId);
    if (!record || record.status !== "pending") {
      sendHtml(
        response,
        409,
        renderError(
          409,
          "App tidak dapat didaftarkan",
          "Status App sudah berubah atau tidak valid.",
        ),
        pageHeaders(),
      );
      return;
    }
    if (code === null) {
      record.status = "error";
      record.error = "Kode manifest tidak ada pada callback.";
      sendHtml(
        response,
        400,
        renderError(400, "Callback tidak valid", record.error),
        pageHeaders(),
      );
      return;
    }
    let exchanged: ExchangedManifest;
    try {
      exchanged = await exchangeManifestCode({
        fetchImpl,
        apiUrl,
        code,
        expectedName: record.app.name,
        expectedOrganization: config.organization,
        expectedPermissions: record.app.permissions,
      });
    } catch (error) {
      record.status = "error";
      record.error = safeErrorText(error);
      logger(`[provisioning] penukaran manifest ${record.app.id} gagal: ${record.error}`);
      sendHtml(
        response,
        502,
        renderError(
          502,
          "Pembuatan App gagal diverifikasi",
          `${record.error}. Tidak ada variabel atau secret yang ditulis. Periksa App di GitHub tanpa menghapus App lama.`,
        ),
        pageHeaders(),
      );
      return;
    }
    record.appId = exchanged.appId;
    record.slug = exchanged.slug;
    record.permissions = exchanged.permissions;
    record.privateKey = exchanged.privateKey;
    record.status = "registered";
    logger(`[provisioning] App ${record.app.id} dibuat dengan ID ${String(record.appId)}`);
    sendHtml(
      response,
      200,
      renderInstall(record, config, storeHostVerifier !== undefined),
      pageHeaders(),
    );
  }

  async function handleVerify(
    record: ProvisioningRecord | undefined,
    response: ServerResponse,
  ): Promise<void> {
    if (!record) {
      sendHtml(
        response,
        404,
        renderError(404, "App tidak ditemukan", "App tidak dikenal."),
        pageHeaders(),
      );
      return;
    }
    if (isTerminalStatus(record.status)) {
      checkCompletion();
      sendHtml(
        response,
        200,
        renderDone(
          record,
          config,
          records.every((entry) => isTerminalStatus(entry.status)),
          records.some((entry) => entry.status === "pending-host"),
        ),
        pageHeaders(),
      );
      return;
    }
    const appId = record.appId;
    const privateKey = record.privateKey;
    if (record.status !== "registered" || appId === null || privateKey === null) {
      sendHtml(
        response,
        409,
        renderError(409, "App belum siap diverifikasi", "Daftarkan App terlebih dahulu."),
        pageHeaders(),
      );
      return;
    }
    let verified: VerifiedInstallation;
    try {
      verified = await verifyInstallation({
        fetchImpl,
        apiUrl,
        appId,
        privateKey,
        organization: config.organization,
        repository: record.app.repository,
        expectedPermissions: record.app.permissions,
        expectedName: record.app.name,
        expectedSlug: record.slug,
      });
      if (
        verified.appId !== appId ||
        verified.installationId <= 0 ||
        verified.repositoryId <= 0 ||
        verified.repository.toLowerCase() !== record.app.repository.fullName.toLowerCase() ||
        (verified.slug !== null && verified.slug !== record.slug)
      ) {
        throw new Error("Identitas instalasi hasil verifikasi tidak cocok dengan target profil");
      }
    } catch (error) {
      const message = safeErrorText(error);
      logger(`[provisioning] verifikasi instalasi ${record.app.id} gagal: ${message}`);
      sendHtml(
        response,
        422,
        page(
          "Verifikasi instalasi gagal",
          joinLines([
            '<h1 class="err">Verifikasi instalasi gagal</h1>',
            "<p>" + escapeHtml(message) + "</p>",
            "<p>Tidak ada variabel atau secret yang ditulis. Pastikan instalasi memakai <strong>Only select repositories</strong> tepat pada <code>" +
              escapeHtml(record.app.repository.fullName) +
              "</code> dan setiap Environment terkait memiliki tepat satu kebijakan branch <code>main</code> tanpa tag atau all/protected branches, lalu coba lagi.</p>",
            '<form method="post" action="/verify/' + encodeURIComponent(record.app.id) + '">',
            '<button type="submit">Verifikasi ulang</button>',
            "</form>",
            '<p><a href="/">Kembali ke daftar</a></p>',
          ]),
        ),
        pageHeaders(),
      );
      return;
    }
    let hostInstall: { readonly keyPath: string; readonly metadataPath: string } | null = null;
    if (record.app.hostOnly && storeHostVerifier) {
      try {
        hostInstall = await storeHostVerifier({
          appId,
          installationId: verified.installationId,
          repositoryId: verified.repositoryId,
          repository: verified.repository,
          privateKey,
          credentialKind: record.app.id === "preview" ? "preview" : "verifier",
        });
      } catch (error) {
        const message = safeErrorText(error);
        logger(`[provisioning] pemasangan kredensial host ${record.app.id} gagal: ${message}`);
        sendHtml(
          response,
          502,
          page(
            "Pemasangan kredensial host gagal",
            joinLines([
              '<h1 class="err">Pemasangan kredensial host gagal</h1>',
              "<p>" + escapeHtml(message) + "</p>",
              "<p>Instalasi sudah terverifikasi tetapi kredensial verifier belum tersimpan di host. Perbaiki akses supervisor lalu coba lagi; kunci privat tetap hanya di memori proses ini.</p>",
              '<form method="post" action="/verify/' + encodeURIComponent(record.app.id) + '">',
              '<button type="submit">Verifikasi dan simpan ulang</button>',
              "</form>",
              '<p><a href="/">Kembali ke daftar</a></p>',
            ]),
          ),
          pageHeaders(),
        );
        return;
      }
    }
    let stored: { readonly written: WrittenCredential[] } = { written: [] };
    if (!record.app.hostOnly) {
      try {
        stored = await storeAppCredentials({
          app: record.app,
          appId,
          installationId: verified.installationId,
          privateKey,
          settingsRepository: config.settingsRepository,
          verified,
          runGh,
        });
      } catch (error) {
        const message = safeErrorText(error);
        if (isRecord(error) && error["code"] === "ENVIRONMENT_POLICY") {
          logger(`[provisioning] gate environment ${record.app.id} gagal: ${message}`);
          sendHtml(
            response,
            422,
            page(
              "Verifikasi environment gagal",
              joinLines([
                '<h1 class="err">Verifikasi environment gagal</h1>',
                "<p>" + escapeHtml(message) + "</p>",
                "<p>Tidak ada variabel atau secret yang ditulis. Pastikan setiap Environment terkait memiliki tepat satu kebijakan branch <code>main</code> tanpa tag atau all/protected branches, lalu coba lagi.</p>",
                '<form method="post" action="/verify/' + encodeURIComponent(record.app.id) + '">',
                '<button type="submit">Verifikasi ulang</button>',
                "</form>",
                '<p><a href="/">Kembali ke daftar</a></p>',
              ]),
            ),
            pageHeaders(),
          );
          return;
        }
        logger(`[provisioning] penyimpanan kredensial ${record.app.id} gagal: ${message}`);
        sendHtml(
          response,
          500,
          page(
            "Penyimpanan kredensial gagal",
            joinLines([
              '<h1 class="err">Penyimpanan kredensial gagal</h1>',
              "<p>" + escapeHtml(message) + "</p>",
              "<p>Instalasi sudah terverifikasi. Perbaiki autentikasi gh lalu coba lagi; kunci privat tetap hanya di memori proses ini.</p>",
              '<form method="post" action="/verify/' + encodeURIComponent(record.app.id) + '">',
              '<button type="submit">Verifikasi dan simpan ulang</button>',
              "</form>",
              '<p><a href="/">Kembali ke daftar</a></p>',
            ]),
          ),
          pageHeaders(),
        );
        return;
      }
    }
    privateKey.fill(0);
    record.privateKey = null;
    record.installationId = verified.installationId;
    record.repositoryId = verified.repositoryId;
    record.verifiedRepository = verified.repository;
    record.written = stored.written;
    record.hostInstall = hostInstall;
    record.status = record.app.hostOnly && hostInstall === null ? "pending-host" : "done";
    const allTerminal = records.every((candidate) => isTerminalStatus(candidate.status));
    const anyPendingHost = records.some((candidate) => candidate.status === "pending-host");
    logger(
      record.status === "pending-host"
        ? `[provisioning] App ${record.app.id} pending pemasangan host: instalasi ${String(verified.installationId)}, repo ${verified.repository}, id repo ${String(verified.repositoryId)}`
        : `[provisioning] App ${record.app.id} selesai: instalasi ${String(verified.installationId)}, repo ${verified.repository}, id repo ${String(verified.repositoryId)}`,
    );
    const html = renderDone(record, config, allTerminal, anyPendingHost);
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      ...pageHeaders(),
    });
    response.end(html, () => {
      if (allTerminal) checkCompletion();
    });
  }

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const host = (request.headers.host ?? "").toLowerCase();
    const allowedHosts = new Set([`${LOOPBACK_HOST}:${String(port)}`, `localhost:${String(port)}`]);
    if (!allowedHosts.has(host)) {
      sendHtml(
        response,
        403,
        renderError(403, "Host ditolak", "Server hanya menerima loopback."),
        pageHeaders(),
      );
      return;
    }
    let url: URL;
    try {
      url = new URL(request.url ?? "/", `http://${LOOPBACK_HOST}:${String(port)}`);
    } catch {
      sendHtml(
        response,
        400,
        renderError(400, "Permintaan tidak valid", "URL tidak valid."),
        pageHeaders(),
      );
      return;
    }
    const path = url.pathname;
    if (request.method === "GET" && path === "/") {
      sendHtml(response, 200, renderHome(records, config), pageHeaders());
      return;
    }
    if (request.method === "GET" && path === "/callback") {
      await handleCallback(url, response);
      return;
    }
    const registerMatch = /^\/register\/([^/]+)$/.exec(path);
    if (request.method === "GET" && registerMatch) {
      let app: ProvisioningApp;
      try {
        app = requireApp(config, decodeURIComponent(registerMatch[1] ?? ""));
      } catch {
        sendHtml(
          response,
          404,
          renderError(404, "App tidak ditemukan", "App tidak dikenal."),
          pageHeaders(),
        );
        return;
      }
      const record = byId.get(app.id);
      if (!record) {
        sendHtml(
          response,
          404,
          renderError(404, "App tidak ditemukan", "App tidak dikenal."),
          pageHeaders(),
        );
        return;
      }
      if (record.status !== "pending") {
        sendHtml(
          response,
          409,
          renderError(409, "App sudah didaftarkan", "Gunakan halaman instalasi yang tersedia."),
          pageHeaders(),
        );
        return;
      }
      const state = stateStore.issue(app.id);
      sendHtml(
        response,
        200,
        renderRegister(record, config, state, port),
        pageHeaders(DEFAULT_GITHUB_URL),
      );
      return;
    }
    const installMatch = /^\/install\/([^/]+)$/.exec(path);
    if (request.method === "GET" && installMatch) {
      const record = byId.get(decodeURIComponent(installMatch[1] ?? ""));
      if (!record) {
        sendHtml(
          response,
          404,
          renderError(404, "App tidak ditemukan", "App tidak dikenal."),
          pageHeaders(),
        );
        return;
      }
      if (isTerminalStatus(record.status)) {
        sendHtml(
          response,
          200,
          renderDone(
            record,
            config,
            records.every((entry) => isTerminalStatus(entry.status)),
            records.some((entry) => entry.status === "pending-host"),
          ),
          pageHeaders(),
        );
        return;
      }
      if (record.status !== "registered") {
        sendHtml(
          response,
          409,
          renderError(409, "App belum dibuat", "Daftarkan App terlebih dahulu."),
          pageHeaders(),
        );
        return;
      }
      sendHtml(
        response,
        200,
        renderInstall(record, config, storeHostVerifier !== undefined),
        pageHeaders(),
      );
      return;
    }
    const verifyMatch = /^\/verify\/([^/]+)$/.exec(path);
    if (request.method === "POST" && verifyMatch) {
      request.resume();
      const record = byId.get(decodeURIComponent(verifyMatch[1] ?? ""));
      await handleVerify(record, response);
      return;
    }
    response.writeHead(405, {
      Allow: "GET, POST",
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end("Metode tidak diizinkan");
  }

  const server = createServer((request, response) => {
    Promise.resolve(handleRequest(request, response)).catch(() => {
      if (!response.headersSent) {
        sendHtml(
          response,
          500,
          renderError(500, "Kesalahan internal", "Terjadi kesalahan pada server loopback."),
          pageHeaders(),
        );
      } else {
        response.destroy();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, LOOPBACK_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = isRecord(address) ? address["port"] : undefined;
  if (typeof actualPort !== "number") {
    server.close();
    fail("Alamat loopback tidak dapat dibaca");
  }
  port = actualPort;
  const baseUrl = `http://${LOOPBACK_HOST}:${String(port)}`;

  return {
    server,
    port,
    url: baseUrl,
    config,
    stateStore,
    records,
    completion,
    async close(): Promise<void> {
      for (const record of records) {
        if (record.privateKey) {
          record.privateKey.fill(0);
          record.privateKey = null;
        }
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      });
    },
  };
}
