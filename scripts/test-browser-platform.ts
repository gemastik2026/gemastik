import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { z } from "zod";

const root = resolve(import.meta.dirname, "..");
const composeFile = resolve(root, "systems/platform/compose.yml");
const runId = randomUUID().replace(/-/g, "").slice(0, 12);
const projectPrefix = "quality-browser";
const projectName = `${projectPrefix}-${runId}`;
const networkName = `${projectName}-net`;
const postgresVolume = `${projectName}-pg`;
const seaweedfsVolume = `${projectName}-fs`;
const apiImage = `${projectPrefix}-platform-api:${runId}`;
const webImage = `${projectPrefix}-platform-web:${runId}`;
const tempDir = mkdtempSync(join(tmpdir(), "quality-browser-"));
const envFile = join(tempDir, "compose.env");
const overrideFile = join(tempDir, "compose.override.yml");

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomKeyBase64(): string {
  return randomBytes(32).toString("base64");
}

function randomToken(): string {
  return randomBytes(24).toString("base64url");
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, checksum]);
}

function makePng(width: number, height: number, color: [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const row = Buffer.alloc(1 + width * 4);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 4] = color[0];
    row[2 + x * 4] = color[1];
    row[3 + x * 4] = color[2];
    row[4 + x * 4] = 255;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

interface RunDockerOptions {
  env?: NodeJS.ProcessEnv;
  allowFailure?: boolean;
}

function runDocker(args: string[], options: RunDockerOptions = {}) {
  const result = spawnSync("docker", args, {
    cwd: root,
    encoding: "utf8",
    env: options.env ?? process.env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!options.allowFailure && result.status !== 0) {
    const output = `${result.stdout}\n${result.stderr}`.trim();
    throw new Error(
      `docker ${args.slice(0, 4).join(" ")} failed (${String(result.status)}): ${output.slice(-4000)}`,
    );
  }
  return result;
}

const postgresUser = `qb_${randomBytes(4).toString("hex")}`;
const postgresPassword = randomBytes(24).toString("hex");
const postgresDatabase = `qb_${randomBytes(4).toString("hex")}`;
const storageAccessKey = `qb${randomBytes(8).toString("hex")}`;
const storageSecretKey = randomBytes(24).toString("hex");
const internalToken = randomToken();
const mcpCredentialKeyBase64 = randomKeyBase64();
const govAgentCookieHashKey = randomKeyBase64();
const govAgentAttachmentKey = randomKeyBase64();
const lightragServiceToken = randomToken();
const lightragSigningSecret = randomKeyBase64();
const lightragWorkspaceSecret = randomKeyBase64();
const adminEmail = `admin-${runId}@example.test`;
const adminPassword = randomBytes(18).toString("base64url");
const institutionSlug = `qa-${runId}`;
const institutionName = `QA-Instansi-${runId}`;
const memberEmail = `member-${runId}@example.test`;
const memberPassword = randomBytes(18).toString("base64url");
const memberDisplayName = `QA-Member-${runId}`;
const connectionName = `QA-MCP-${runId}`;
const skillName = `Skill-QA-${runId}`;
const skillInstruction = `Panduan-QA-${runId}: gunakan fixture.status untuk verifikasi katalog.`;
const skillResourceContent = `Referensi-QA-${runId}`;

interface ReservedPorts {
  dbPort: number;
  s3Port: number;
  apiPort: number;
  webPort: number;
}

function bindLoopbackEphemeralPort(): Promise<{ server: Server; port: number }> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    const onError = (error: Error) => {
      rejectPort(error);
    };
    server.once("error", onError);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        rejectPort(new Error("Unable to determine reserved loopback port"));
        return;
      }
      resolvePort({ server, port: address.port });
    });
  });
}

async function reservePorts(): Promise<ReservedPorts> {
  const results = await Promise.allSettled([
    bindLoopbackEphemeralPort(),
    bindLoopbackEphemeralPort(),
    bindLoopbackEphemeralPort(),
    bindLoopbackEphemeralPort(),
  ]);
  const servers = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  try {
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
    const [db, s3, api, web] = servers;
    if (!db || !s3 || !api || !web) {
      throw new Error("Unable to reserve all loopback ports");
    }
    const uniquePorts = new Set(servers.map((entry) => entry.port));
    assert.equal(uniquePorts.size, servers.length, "Loopback port reservation returned duplicates");
    return { dbPort: db.port, s3Port: s3.port, apiPort: api.port, webPort: web.port };
  } finally {
    await Promise.all(
      servers.map(
        ({ server }) =>
          new Promise<void>((resolveClose, rejectClose) => {
            server.close((error) => {
              if (error) rejectClose(error);
              else resolveClose();
            });
          }),
      ),
    );
  }
}

function isPortBindCollision(output: string): boolean {
  return [
    /\bBind for 127\.0\.0\.1:\d+(?:\/tcp)? failed: port is already allocated\b/i,
    /\blisten tcp[46]? 127\.0\.0\.1:\d+: bind: address already in use\b/i,
    /\bfailed to bind host port(?: for)? 127\.0\.0\.1:\d+(?:\/tcp)?\b/i,
    /\b127\.0\.0\.1:\d+(?:\/tcp)?\b[^\n]*\bEADDRINUSE\b/i,
    /\bEADDRINUSE\b[^\n]*\b127\.0\.0\.1:\d+(?:\/tcp)?\b/i,
    /\b127\.0\.0\.1:\d+(?:\/tcp)?\b[^\n]*port is already allocated/i,
  ].some((pattern) => pattern.test(output));
}

let ports: ReservedPorts = { dbPort: 0, s3Port: 0, apiPort: 0, webPort: 0 };
let composeEnv: Record<string, string> = {};
let fullEnv: NodeJS.ProcessEnv = { ...process.env };
let webBase = "";
let apiBase = "";

function applyComposeInputs(nextPorts: ReservedPorts): void {
  ports = nextPorts;
  const { dbPort, s3Port, apiPort, webPort } = nextPorts;
  webBase = `http://127.0.0.1:${String(webPort)}`;
  apiBase = `http://127.0.0.1:${String(apiPort)}`;
  composeEnv = {
    NODE_ENV: "production",
    POSTGRES_USER: postgresUser,
    POSTGRES_PASSWORD: postgresPassword,
    POSTGRES_DB: postgresDatabase,
    PLATFORM_DB_PORT: String(dbPort),
    PLATFORM_SEAWEEDFS_PORT: String(s3Port),
    STORAGE_ACCESS_KEY: storageAccessKey,
    STORAGE_SECRET_KEY: storageSecretKey,
    STORAGE_PUBLIC_ENDPOINT: `http://127.0.0.1:${String(s3Port)}`,
    STORAGE_REGION: "us-east-1",
    STORAGE_URL_TTL_SECONDS: "300",
    PLATFORM_API_PORT: String(apiPort),
    PLATFORM_WEB_PORT: String(webPort),
    APP_URL: `http://127.0.0.1:${String(webPort)}`,
    TRUSTED_ORIGIN: "",
    INTERNAL_API_TOKEN: internalToken,
    MCP_CREDENTIAL_KEY_BASE64: mcpCredentialKeyBase64,
    GOV_AGENT_COOKIE_HASH_KEY: govAgentCookieHashKey,
    GOV_AGENT_ATTACHMENT_KEY: govAgentAttachmentKey,
    BOOTSTRAP_ADMIN_EMAIL: adminEmail,
    BOOTSTRAP_ADMIN_PASSWORD: adminPassword,
    BOOTSTRAP_ADMIN_NAME: `QA-Admin-${runId}`,
    BOOTSTRAP_INSTITUTION_NAME: institutionName,
    BOOTSTRAP_INSTITUTION_SLUG: institutionSlug,
    BOOTSTRAP_AGENT_NAME: `QA-Agent-${runId}`,
    OLLAMA_BASE_URL: "http://127.0.0.1:9",
    OLLAMA_MODEL: "qa-offline",
    OLLAMA_EMBEDDING_MODEL: "qa-offline",
    LIGHTRAG_ADAPTER_URL: "http://127.0.0.1:9",
    LIGHTRAG_SERVICE_TOKEN: lightragServiceToken,
    LIGHTRAG_SIGNING_SECRET: lightragSigningSecret,
    LIGHTRAG_WORKSPACE_SECRET: lightragWorkspaceSecret,
    FIRECRAWL_BASE_URL: "http://127.0.0.1:9",
    SCREENSHOT_FALLBACK_BASE_URL: "http://127.0.0.1:9",
    PLATFORM_MCP_AGGREGATE_DEV: "false",
    GOV_AGENT_MCP_APPS_ENABLED: "false",
    GOV_AGENT_FORM_AI_ENABLED: "false",
    GOV_AGENT_FORM_ENABLED: "true",
    GOV_AGENT_MAX_TOOL_STEPS: "8",
    PLATFORM_POSTGRES_VOLUME: postgresVolume,
    PLATFORM_SEAWEEDFS_VOLUME: seaweedfsVolume,
    QB_API_IMAGE: apiImage,
    QB_WEB_IMAGE: webImage,
    QB_NETWORK_NAME: networkName,
    QB_POSTGRES_VOLUME: postgresVolume,
    QB_SEAWEEDFS_VOLUME: seaweedfsVolume,
  };
  fullEnv = { ...process.env, ...composeEnv };

  writeFileSync(
    envFile,
    `${Object.entries(composeEnv)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
    "utf8",
  );
  writeFileSync(
    overrideFile,
    [
      "services:",
      "  platform-db:",
      "    ports: !override",
      '      - "127.0.0.1:${PLATFORM_DB_PORT}:5432"',
      "  platform-seaweedfs-s3:",
      "    ports: !override",
      '      - "127.0.0.1:${PLATFORM_SEAWEEDFS_PORT}:8333"',
      "  platform-api:",
      "    image: ${QB_API_IMAGE}",
      "    ports: !override",
      '      - "127.0.0.1:${PLATFORM_API_PORT}:4000"',
      "  platform-web:",
      "    image: ${QB_WEB_IMAGE}",
      "    ports: !override",
      '      - "127.0.0.1:${PLATFORM_WEB_PORT}:3000"',
      "networks:",
      "  default:",
      "    name: ${QB_NETWORK_NAME}",
      "volumes:",
      "  platform_postgres_data:",
      "    name: ${QB_POSTGRES_VOLUME}",
      "  platform_seaweedfs_data:",
      "    name: ${QB_SEAWEEDFS_VOLUME}",
      "",
    ].join("\n"),
    "utf8",
  );
}

const composeArgs = [
  "compose",
  "-p",
  projectName,
  "--env-file",
  envFile,
  "-f",
  composeFile,
  "-f",
  overrideFile,
];

const composeConfigSchema = z
  .object({
    name: z.string(),
    networks: z
      .object({
        default: z.object({ name: z.string() }).loose(),
      })
      .loose(),
    volumes: z
      .object({
        platform_postgres_data: z.object({ name: z.string() }).loose(),
        platform_seaweedfs_data: z.object({ name: z.string() }).loose(),
      })
      .loose(),
    services: z.record(
      z.string(),
      z
        .object({
          image: z.string().optional(),
          ports: z
            .array(
              z
                .object({
                  host_ip: z.string().optional(),
                  target: z.number().optional(),
                })
                .loose(),
            )
            .optional(),
        })
        .loose(),
    ),
  })
  .loose();

interface HealthResponse {
  status?: string;
  database?: string;
  storage?: string;
}
interface ProfileRow {
  id: string;
}
interface InstitutionRow {
  id: string;
  slug: string;
  name: string;
}
interface LogoPathRow {
  logo_path: string;
}
interface MemberCountRow {
  count: number;
}
interface JobSpaceRow {
  knowledge_space_id: string;
}

function compose(args: string[], options: RunDockerOptions = {}) {
  return runDocker([...composeArgs, ...args], { ...options, env: fullEnv });
}

async function waitFor(
  label: string,
  check: () => Promise<unknown>,
  timeoutMs = 240000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return;
    } catch (error) {
      lastError = error;
    }
    await delay(1000);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError instanceof Error ? `: ${lastError.message}` : ""}`,
  );
}

async function login(page: Page, email: string, password: string, expectedPath: string) {
  await page.goto(`${webBase}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await Promise.all([
    page.waitForURL((url) => url.pathname === expectedPath, { timeout: 60000 }),
    page.getByRole("button", { name: "Masuk", exact: true }).click(),
  ]);
}

async function sessionCookie(context: BrowserContext): Promise<string> {
  const cookies = await context.cookies(webBase);
  const cookie = cookies.find((entry) => entry.name === "gov_agent_session");
  assert.ok(cookie?.value, "authenticated session cookie missing");
  return cookie.value;
}

let browser: Browser | undefined;
let db: pg.Client | undefined;
let s3: S3Client | undefined;
let composeTouched = false;
const createdImageTags = [apiImage, webImage];
let syncCleanupDone = false;
let signalCleanupStarted = false;

function errorText(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

function reportCleanupFailure(label: string, error: unknown): void {
  process.stderr.write(`Cleanup failed (${label}): ${errorText(error)}\n`);
  if (process.exitCode === undefined || process.exitCode === 0) {
    process.exitCode = 1;
  }
}

function runCleanupDocker(
  args: string[],
  label: string,
  options: { ignoreMissingImage?: boolean } = {},
): void {
  try {
    const result = runDocker(args, { allowFailure: true, env: fullEnv });
    if (result.status === 0) return;
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (options.ignoreMissingImage && /no such image/i.test(output)) return;
    reportCleanupFailure(
      label,
      new Error(`docker exited with status ${String(result.status)}: ${output.slice(-2000)}`),
    );
  } catch (error) {
    reportCleanupFailure(label, error);
  }
}

function runSyncCleanup(): void {
  if (syncCleanupDone) return;
  syncCleanupDone = true;
  if (composeTouched) {
    runCleanupDocker(
      [...composeArgs, "down", "-v", "--remove-orphans", "--timeout", "15"],
      "compose down",
    );
  }
  for (const image of createdImageTags) {
    runCleanupDocker(["image", "rm", image], `remove image ${image}`, {
      ignoreMissingImage: true,
    });
  }
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch (error) {
    reportCleanupFailure("remove temp directory", error);
  }
}

const cleanupSignals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];
const installedSignals: NodeJS.Signals[] = [];

function cleanupSignalExitCode(signal: NodeJS.Signals): number {
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  if (signal === "SIGHUP") return 129;
  if (signal === "SIGBREAK") return 149;
  return 1;
}

function handleCleanupSignal(signal: NodeJS.Signals): void {
  if (signalCleanupStarted) return;
  signalCleanupStarted = true;
  try {
    runSyncCleanup();
  } finally {
    process.exit(cleanupSignalExitCode(signal));
  }
}

function installSignalHandlers(): void {
  for (const signal of cleanupSignals) {
    if (signal === "SIGBREAK" && process.platform !== "win32") continue;
    process.on(signal, handleCleanupSignal);
    installedSignals.push(signal);
  }
}

function detachSignalHandlers(): void {
  for (const signal of installedSignals) {
    process.off(signal, handleCleanupSignal);
  }
  installedSignals.length = 0;
}

try {
  installSignalHandlers();
  ports = await reservePorts();
  applyComposeInputs(ports);

  const existingProjectContainers = runDocker([
    "ps",
    "-aq",
    "--filter",
    `label=com.docker.compose.project=${projectName}`,
  ]).stdout.trim();
  assert.equal(
    existingProjectContainers,
    "",
    `Refusing to alter existing ${projectName} project containers`,
  );
  for (const image of createdImageTags) {
    const inspected = runDocker(["image", "inspect", image], { allowFailure: true });
    assert.notEqual(inspected.status, 0, `Refusing to overwrite existing image ${image}`);
  }

  const config = composeConfigSchema.parse(
    JSON.parse(compose(["config", "--format", "json"]).stdout),
  );
  assert.equal(config.name, projectName);
  assert.equal(config.networks.default.name, networkName);
  assert.equal(config.volumes.platform_postgres_data.name, postgresVolume);
  assert.equal(config.volumes.platform_seaweedfs_data.name, seaweedfsVolume);
  assert.equal(config.services["platform-api"]?.image, apiImage);
  assert.equal(config.services["platform-web"]?.image, webImage);
  for (const [service, port] of [
    ["platform-db", 5432],
    ["platform-seaweedfs-s3", 8333],
    ["platform-api", 4000],
    ["platform-web", 3000],
  ] as Array<[string, number]>) {
    const serviceConfig = config.services[service];
    assert.ok(serviceConfig, service);
    const ports = serviceConfig.ports ?? [];
    assert.equal(ports.length, 1, `${service} must expose one loopback port`);
    const onlyPort = ports[0];
    assert.ok(onlyPort);
    assert.equal(onlyPort.host_ip, "127.0.0.1");
    assert.equal(onlyPort.target, port);
  }

  compose(["build", "platform-api", "platform-web"], { env: fullEnv });
  composeTouched = true;
  const services = [
    "platform-db",
    "platform-seaweedfs",
    "platform-seaweedfs-s3",
    "platform-api",
    "platform-web",
  ];
  const maxStartAttempts = 5;
  for (let attempt = 1; ; attempt += 1) {
    const start = compose(["up", "-d", "--no-build", ...services], {
      allowFailure: true,
    });
    if (start.status === 0) break;
    const output = `${start.stdout}\n${start.stderr}`.trim();
    if (attempt < maxStartAttempts && isPortBindCollision(output)) {
      compose(["down", "-v", "--remove-orphans", "--timeout", "15"]);
      applyComposeInputs(await reservePorts());
      continue;
    }
    throw new Error(`docker compose up failed (${String(start.status)}): ${output.slice(-4000)}`);
  }

  await waitFor("platform API health", async () => {
    const response = await fetch(`${apiBase}/api/health`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return false;
    const body: HealthResponse = z
      .object({ status: z.string(), database: z.string(), storage: z.string() })
      .parse(await response.json());
    return body.status === "ok" && body.database === "ok" && body.storage === "ok";
  });
  await waitFor("platform web health", async () => {
    const response = await fetch(`${webBase}/api/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  });

  db = new pg.Client({
    host: "127.0.0.1",
    port: ports.dbPort,
    user: postgresUser,
    password: postgresPassword,
    database: postgresDatabase,
  });
  await db.connect();

  const adminRow = (
    await db.query<ProfileRow>(
      "select id from public.profiles where global_role = 'platform_admin' and email = $1",
      [adminEmail],
    )
  ).rows[0];
  assert.ok(adminRow, "bootstrap admin profile missing");
  const institution = (
    await db.query<InstitutionRow>(
      "select id, slug, name from public.institutions where slug = $1",
      [institutionSlug],
    )
  ).rows[0];
  assert.ok(institution, "bootstrap institution missing");
  const institutionId = institution.id;

  const connectionId = randomUUID();
  const skillId = randomUUID();
  const skillUri = `skill://${runId}/SKILL.md`;
  const endpoint = `https://${connectionName.toLowerCase()}.example.test/mcp`;
  const instructions = skillInstruction;
  const skillDigest = sha256(instructions);
  const resources = [
    {
      path: "referensi/qa.md",
      uri: `skill://${runId}/referensi/qa.md`,
      mimeType: "text/markdown",
      byteSize: Buffer.byteLength(skillResourceContent, "utf8"),
      content: skillResourceContent,
    },
  ];
  await db.query("begin");
  try {
    await db.query(
      `insert into public.mcp_connections (
         id, institution_id, name, endpoint, reference_adapter, auth_type, status,
         discovery_revision, last_checked_at, created_by, owner_scope,
         published_revision, published_at, published_by, protocol_revision, health_metadata
       ) values (
         $1, $2, $3, $4, false, 'none', 'healthy', 1, now(), $5, 'institution',
         1, now(), $5, '2025-06-18', '{}'::jsonb
       )`,
      [connectionId, institution.id, connectionName, endpoint, adminRow.id],
    );
    await db.query(
      `insert into public.mcp_tools (
         id, connection_id, name, qualified_name, description, input_schema,
         capability_metadata, discovery_revision, is_active, operation_class, admin_disabled
       ) values (
         $1, $2, 'fixture.status', $3, 'Status fixture QA', '{"type":"object"}'::jsonb,
         '{}'::jsonb, 1, true, 'read', false
       )`,
      [randomUUID(), connectionId, `${institution.slug}/${connectionId}/fixture.status`],
    );
    await db.query(
      `insert into public.mcp_skills (
         id, connection_id, uri, name, description, instructions, digest, revision,
         resources, is_active, admin_disabled
       ) values (
         $1, $2, $3, $4, $5, $6, $7, 1, $8::jsonb, true, false
       )`,
      [
        skillId,
        connectionId,
        skillUri,
        skillName,
        `Katalog QA ${runId}`,
        instructions,
        skillDigest,
        JSON.stringify(resources),
      ],
    );
    await db.query(
      `insert into public.mcp_skill_revisions (
         skill_id, connection_id, revision, uri, name, description, instructions,
         digest, resources
       ) values ($1, $2, 1, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        skillId,
        connectionId,
        skillUri,
        skillName,
        `Katalog QA ${runId}`,
        instructions,
        skillDigest,
        JSON.stringify(resources),
      ],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  browser = await chromium.launch({ headless: true });
  const pageErrors: string[] = [];

  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: "id-ID",
  });
  const adminPage = await adminContext.newPage();
  adminPage.on("pageerror", (error) => pageErrors.push(error.message));

  await login(adminPage, adminEmail, adminPassword, "/platform");
  await adminPage.getByRole("link", { name: "Instansi", exact: true }).waitFor({
    timeout: 60000,
  });

  const logoOne = { width: 12, height: 12, bytes: makePng(12, 12, [20, 120, 220]) };
  const logoTwo = { width: 18, height: 18, bytes: makePng(18, 18, [220, 80, 30]) };

  await adminPage.goto(`${webBase}/platform/institutions/${institution.id}`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await adminPage.getByRole("heading", { name: institutionName, exact: true }).waitFor();

  async function uploadLogo(logo: {
    width: number;
    height: number;
    bytes: Buffer;
  }): Promise<string> {
    const logoResponsePromise = adminPage.waitForResponse(
      (response) =>
        response.url().includes("/api/institution-logos?path=") && response.status() === 200,
      { timeout: 60000 },
    );
    await adminPage.locator("#institution-logo").setInputFiles({
      name: "logo-qa.png",
      mimeType: "image/png",
      buffer: logo.bytes,
    });
    await adminPage.getByRole("button", { name: "Simpan logo", exact: true }).click();
    const logoResponse = await logoResponsePromise;
    assert.match(logoResponse.headers()["content-type"] ?? "", /^image\/png/);
    await adminPage.waitForFunction(
      ({ alt, width }) => {
        const images = [...document.images].filter((image) => image.alt === alt);
        return (
          images.length > 0 &&
          images.some((image) => image.complete && image.naturalWidth === width)
        );
      },
      { alt: `Logo ${institutionName}`, width: logo.width },
      { timeout: 30000 },
    );
    const image = adminPage.getByAltText(`Logo ${institutionName}`).first();
    const src = await image.getAttribute("src");
    assert.ok(src);
    assert.ok(src.startsWith("/api/institution-logos?path="));
    const path = new URL(src, webBase).searchParams.get("path");
    assert.ok(path);
    assert.ok(path.startsWith(`${institutionId}/`));
    await adminPage.waitForFunction(
      ({ alt, width }) => {
        const image = [...document.images].find((entry) => entry.alt === alt);
        return Boolean(image?.complete && image.naturalWidth === width);
      },
      { alt: `Logo ${institutionName}`, width: logo.width },
      { timeout: 30000 },
    );
    return path;
  }

  const firstLogoPath = await uploadLogo(logoOne);
  const storedAfterFirst = (
    await db.query<LogoPathRow>("select logo_path from public.institutions where id = $1", [
      institution.id,
    ])
  ).rows[0]?.logo_path;
  assert.equal(storedAfterFirst, firstLogoPath);

  const secondLogoPath = await uploadLogo(logoTwo);
  assert.notEqual(secondLogoPath, firstLogoPath);
  const storedAfterSecond = (
    await db.query<LogoPathRow>("select logo_path from public.institutions where id = $1", [
      institution.id,
    ])
  ).rows[0]?.logo_path;
  assert.equal(storedAfterSecond, secondLogoPath);

  const adminSession = await sessionCookie(adminContext);
  const anonymousLogo = await fetch(
    `${webBase}/api/institution-logos?path=${encodeURIComponent(secondLogoPath)}`,
  );
  assert.equal(anonymousLogo.status, 401);
  const authenticatedLogo = await fetch(
    `${apiBase}/api/institution-logos?path=${encodeURIComponent(secondLogoPath)}`,
    { headers: { cookie: `gov_agent_session=${adminSession}` } },
  );
  assert.equal(authenticatedLogo.status, 200);
  assert.match(authenticatedLogo.headers.get("content-type") ?? "", /^image\/png/);
  assert.deepEqual(Buffer.from(await authenticatedLogo.arrayBuffer()), logoTwo.bytes);
  const removedLogo = await fetch(
    `${apiBase}/api/institution-logos?path=${encodeURIComponent(firstLogoPath)}`,
    { headers: { cookie: `gov_agent_session=${adminSession}` } },
  );
  assert.equal(removedLogo.status, 404);

  await adminPage.getByRole("button", { name: "Tambah admin instansi", exact: true }).click();
  const dialog = adminPage.getByRole("dialog");
  await dialog.waitFor();
  await dialog.getByLabel("Nama", { exact: true }).fill(memberDisplayName);
  await dialog.getByLabel("Email", { exact: true }).fill(memberEmail);
  await dialog.getByLabel("Kata sandi", { exact: true }).fill(memberPassword);
  await dialog.getByRole("button", { name: "Tambah admin", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 30000 });
  await adminPage.getByText(memberEmail, { exact: true }).waitFor({ timeout: 30000 });
  const memberRow = (
    await db.query<MemberCountRow>(
      "select count(*)::int as count from public.institution_members m join auth.users u on u.id = m.user_id where m.institution_id = $1 and u.email = $2",
      [institution.id, memberEmail],
    )
  ).rows[0];
  assert.equal(memberRow?.count, 1);

  const memberContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: "id-ID",
  });
  const memberPage = await memberContext.newPage();
  memberPage.on("pageerror", (error) => pageErrors.push(error.message));
  await login(memberPage, memberEmail, memberPassword, `/workspace/${institutionSlug}`);
  await memberPage
    .getByRole("navigation", { name: "Navigasi workspace" })
    .waitFor({ timeout: 60000 });
  const workspaceLogoResponsePromise = memberPage.waitForResponse(
    (response) =>
      response.url().includes("/api/institution-logos?path=") && response.status() === 200,
    { timeout: 30000 },
  );
  await memberPage.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  const workspaceLogoResponse = await workspaceLogoResponsePromise;
  assert.equal(workspaceLogoResponse.status(), 200);
  const workspaceLogoSrc = await memberPage
    .getByAltText(`Logo ${institutionName}`)
    .first()
    .getAttribute("src");
  assert.ok(workspaceLogoSrc);
  assert.ok(workspaceLogoSrc.startsWith("/api/institution-logos?path="));
  assert.equal(new URL(workspaceLogoSrc, webBase).searchParams.get("path"), secondLogoPath);
  await memberPage.waitForFunction(
    ({ alt, width }) => {
      const images = [...document.images].filter((image) => image.alt === alt);
      return (
        images.length > 0 && images.every((image) => image.complete && image.naturalWidth === width)
      );
    },
    { alt: `Logo ${institutionName}`, width: logoTwo.width },
    { timeout: 30000 },
  );
  await memberContext.close();

  const pollRequests: Array<{ url: string; time: number }> = [];
  adminPage.on("request", (request) => {
    if (request.method() === "GET") {
      pollRequests.push({ url: request.url(), time: Date.now() });
    }
  });

  await adminPage.goto(`${webBase}/platform/knowledge/web-scraping`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await adminPage.getByRole("heading", { name: "Scrape Jobs", exact: true }).waitFor({
    timeout: 60000,
  });
  const sourceUrl = `https://example.test/qa-${runId}`;
  await adminPage.locator("#scrape-source-url").fill(sourceUrl);
  const createJobPromise = adminPage.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/platform/scrape-jobs",
    { timeout: 60000 },
  );
  await adminPage.getByRole("button", { name: "Start job", exact: true }).click();
  const createJobResponse = await createJobPromise;
  assert.equal(createJobResponse.status(), 201);
  const createdJob = z
    .object({ id: z.string(), operation: z.string(), state: z.string() })
    .parse(await createJobResponse.json());
  const jobId = createdJob.id;
  assert.equal(createdJob.operation, "scrape");
  assert.equal(createdJob.state, "queued");
  await adminPage.getByText(sourceUrl, { exact: true }).waitFor({ timeout: 30000 });
  await adminPage.getByText("Waiting for results", { exact: true }).waitFor({
    timeout: 30000,
  });

  const jobSpaceId = (
    await db.query<JobSpaceRow>(
      "select knowledge_space_id from public.web_scrape_jobs where id = $1",
      [jobId],
    )
  ).rows[0]?.knowledge_space_id;
  assert.ok(jobSpaceId);
  const resultId = randomUUID();
  const runIdRow = randomUUID();
  const itemId = randomUUID();
  const markdown = `# QA Screenshot\n\nQA-PREVIEW-${runId}\n`;
  const markdownBytes = Buffer.from(markdown, "utf8");
  const markdownChecksum = sha256(markdownBytes);
  const markdownStorageKey = `platform/${jobId}/${resultId}/markdown.md`;
  const screenshotWidth = 32;
  const screenshotHeight = 18;
  const screenshotBytes = makePng(screenshotWidth, screenshotHeight, [40, 180, 120]);
  const screenshotChecksum = sha256(screenshotBytes);
  const screenshotStorageKey = `platform/${jobId}/${resultId}/screenshot.png`;

  s3 = new S3Client({
    region: "us-east-1",
    endpoint: `http://127.0.0.1:${String(ports.s3Port)}`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: storageAccessKey,
      secretAccessKey: storageSecretKey,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  await s3.send(
    new PutObjectCommand({
      Bucket: "web-scrape-files",
      Key: markdownStorageKey,
      Body: markdownBytes,
      ContentType: "text/markdown",
    }),
  );
  await s3.send(
    new PutObjectCommand({
      Bucket: "web-scrape-files",
      Key: screenshotStorageKey,
      Body: screenshotBytes,
      ContentType: "image/png",
    }),
  );

  await db.query("begin");
  try {
    await db.query(
      `insert into public.web_scrape_runs (
         id, operation, trigger, state, job_id, knowledge_space_id, attempt
       ) values ($1, 'scrape', 'manual', 'completed', $2, $3, 1)`,
      [runIdRow, jobId, jobSpaceId],
    );
    await db.query(
      `insert into public.web_scrape_items (id, canonical_url, knowledge_space_id)
       values ($1, $2, $3)`,
      [itemId, sourceUrl, jobSpaceId],
    );
    await db.query(
      `insert into public.web_scrape_item_revisions (
         id, item_id, run_id, attempt_id, canonical_url, final_url, media_type,
         byte_size, raw_checksum, normalized_checksum, original_storage_key,
         candidate_workspace_key, candidate_document_key, job_id, result_kind,
         state, title, description, available_artifacts, links, images, attributes,
         metadata, knowledge_space_id
       ) values (
         $1, $2, $3, $3, $4, $4, 'text/html', $5, $6, $6, $7, $8, $9, $10, 'content',
         'indexed', 'QA Screenshot Result', 'Hasil uji screenshot QA',
         array['markdown', 'screenshot'], '{}'::text[], '{}'::text[], '[]'::jsonb,
         '{"source":"quality-browser"}'::jsonb, $11
       )`,
      [
        resultId,
        itemId,
        runIdRow,
        sourceUrl,
        markdownBytes.byteLength,
        markdownChecksum,
        markdownStorageKey,
        sha256(`workspace:${runId}`),
        sha256(`document:${runId}`),
        jobId,
        jobSpaceId,
      ],
    );
    await db.query(
      `insert into public.web_scrape_result_artifacts (
         result_id, knowledge_space_id, format, storage_key, media_type, checksum, byte_size
       ) values
         ($1, $2, 'markdown', $3, 'text/markdown', $4, $5),
         ($1, $2, 'screenshot', $6, 'image/png', $7, $8)`,
      [
        resultId,
        jobSpaceId,
        markdownStorageKey,
        markdownChecksum,
        markdownBytes.byteLength,
        screenshotStorageKey,
        screenshotChecksum,
        screenshotBytes.byteLength,
      ],
    );
    await db.query(
      `update public.web_scrape_jobs
          set state = 'completed',
              counts = jsonb_build_object('discovered', 0, 'acquired', 1, 'failed', 0, 'needsReview', 0, 'indexing', 0, 'indexed', 1, 'rejected', 0),
              request_options = null,
              options_purged_at = now(),
              terminal_at = now(),
              state_changed_at = now(),
              updated_at = now(),
              attempt_count = 1
        where id = $1`,
      [jobId],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  await adminPage.getByText("completed", { exact: true }).waitFor({ timeout: 15000 });
  await adminPage
    .getByRole("button", { name: /^QA Screenshot Result/ })
    .waitFor({ timeout: 15000 });
  await adminPage.getByText(`QA-PREVIEW-${runId}`, { exact: false }).waitFor({ timeout: 15000 });
  await delay(250);
  const terminalMark = Date.now();
  await delay(2200);
  assert.equal(
    pollRequests.filter(
      (request) =>
        request.time > terminalMark && request.url.includes(`/api/platform/scrape-jobs/${jobId}`),
    ).length,
    0,
    "polling continued after terminal job state",
  );

  const screenshotPath = `/api/platform/scrape-jobs/${jobId}/artifacts/${resultId}/screenshot`;
  const screenshotResponsePromise = adminPage.waitForResponse(
    (response) => response.request().method() === "GET" && response.url().includes(screenshotPath),
    { timeout: 30000 },
  );
  await adminPage.getByRole("tab", { name: "Screenshot", exact: true }).click();
  const screenshotResponse = await screenshotResponsePromise;
  assert.equal(screenshotResponse.status(), 200);
  assert.match(screenshotResponse.headers()["content-type"] ?? "", /^image\/png/);
  const screenshotImage = adminPage.getByAltText("Stored result screenshot", { exact: true });
  await screenshotImage.waitFor({ timeout: 15000 });
  await screenshotImage.scrollIntoViewIfNeeded();
  await screenshotImage.evaluate((element) => {
    if (!(element instanceof HTMLImageElement)) throw new Error("Expected HTMLImageElement");
    return element.decode();
  });
  assert.equal(
    await screenshotImage.evaluate((element) =>
      element instanceof HTMLImageElement ? element.naturalWidth : -1,
    ),
    screenshotWidth,
  );
  assert.equal(
    await screenshotImage.evaluate((element) =>
      element instanceof HTMLImageElement ? element.naturalHeight : -1,
    ),
    screenshotHeight,
  );
  const renderedScreenshotSrc = await screenshotImage.getAttribute("src");
  assert.ok(renderedScreenshotSrc);
  assert.ok(renderedScreenshotSrc.includes(screenshotPath));

  const directScreenshot = await fetch(`${apiBase}${screenshotPath}`, {
    headers: { cookie: `gov_agent_session=${await sessionCookie(adminContext)}` },
  });
  assert.equal(directScreenshot.status, 200);
  assert.match(directScreenshot.headers.get("content-type") ?? "", /^image\/png/);
  assert.equal(sha256(Buffer.from(await directScreenshot.arrayBuffer())), screenshotChecksum);
  const anonymousScreenshot = await fetch(`${webBase}${screenshotPath}`);
  assert.equal(anonymousScreenshot.status, 401);

  const secondSourceUrl = `https://example.test/switch-${runId}`;
  await adminPage.locator("#scrape-source-url").fill(secondSourceUrl);
  const secondCreateJobPromise = adminPage.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/platform/scrape-jobs",
    { timeout: 60000 },
  );
  await adminPage.getByRole("button", { name: "Start job", exact: true }).click();
  const secondCreateJobResponse = await secondCreateJobPromise;
  assert.equal(secondCreateJobResponse.status(), 201);
  const secondJob = z
    .object({ id: z.string(), state: z.string() })
    .parse(await secondCreateJobResponse.json());
  assert.notEqual(secondJob.id, jobId);
  assert.equal(secondJob.state, "queued");
  await adminPage.getByText(secondSourceUrl, { exact: true }).waitFor({ timeout: 30000 });
  await adminPage
    .getByRole("button", { name: /^QA Screenshot Result/ })
    .waitFor({ state: "detached", timeout: 15000 });

  await adminPage.goto(`${webBase}/platform/mcp`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await adminPage.getByRole("heading", { name: "Integrasi MCP", exact: true }).waitFor({
    timeout: 60000,
  });
  await delay(250);
  const unmountMark = Date.now();
  await delay(2200);
  assert.equal(
    pollRequests.filter(
      (request) =>
        request.time > unmountMark &&
        request.url.includes(`/api/platform/scrape-jobs/${secondJob.id}`),
    ).length,
    0,
    "polling continued after leaving playground",
  );

  const connectionRow = adminPage
    .getByRole("row")
    .filter({ hasText: connectionName })
    .filter({ visible: true })
    .first();
  await connectionRow.waitFor({ timeout: 30000 });
  await connectionRow.getByRole("link", { name: "Kelola", exact: true }).click();
  await adminPage.waitForURL(`**/platform/mcp/${connectionId}`, { timeout: 60000 });
  await adminPage
    .getByRole("heading", { name: connectionName, exact: true })
    .waitFor({ timeout: 30000 });
  await adminPage.getByText("Katalog Skill instansi", { exact: true }).waitFor({
    timeout: 30000,
  });
  await adminPage.getByRole("link", { name: skillName, exact: true }).click();
  await adminPage.waitForURL(`**/platform/skills/${skillId}`, { timeout: 60000 });
  await adminPage.getByRole("heading", { name: skillName, exact: true }).waitFor({
    timeout: 30000,
  });
  await adminPage.getByText(skillInstruction, { exact: true }).waitFor({ timeout: 30000 });
  await adminPage.getByText("Lihat isi referensi", { exact: true }).click();
  await adminPage.getByText(skillResourceContent, { exact: true }).waitFor({ timeout: 30000 });

  await adminPage.goto(`${webBase}/platform/skills`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await adminPage
    .getByRole("heading", { name: "Katalog Skill MCP", exact: true })
    .waitFor({ timeout: 60000 });
  const searchForm = adminPage.getByRole("search");
  await searchForm.getByLabel("Cari Skill", { exact: true }).fill(skillName);
  await searchForm.getByRole("button", { name: "Terapkan", exact: true }).click();
  await adminPage.waitForURL(
    (url) => url.pathname === "/platform/skills" && url.searchParams.get("search") === skillName,
    {
      timeout: 60000,
    },
  );
  const skillRow = adminPage.getByRole("row").filter({ hasText: skillName }).first();
  await skillRow.waitFor({ timeout: 30000 });
  await skillRow.getByText(connectionName, { exact: true }).waitFor({ timeout: 30000 });
  await skillRow
    .getByText(`${institutionName} · Aktif`, { exact: true })
    .waitFor({ timeout: 30000 });
  await skillRow.getByRole("link", { name: skillName, exact: true }).click();
  await adminPage.waitForURL(`**/platform/skills/${skillId}`, { timeout: 60000 });
  await adminPage
    .getByRole("heading", { name: skillName, exact: true })
    .waitFor({ timeout: 30000 });

  assert.deepEqual(pageErrors, []);
  console.log(
    JSON.stringify(
      {
        status: "passed",
        project: projectName,
        network: networkName,
        volumes: { postgres: postgresVolume, seaweedfs: seaweedfsVolume },
        loopbackPorts: {
          db: ports.dbPort,
          seaweedfs: ports.s3Port,
          api: ports.apiPort,
          web: ports.webPort,
        },
        institution: { id: institution.id, slug: institution.slug },
        logo: {
          firstPath: firstLogoPath,
          secondPath: secondLogoPath,
          uploadedViaUi: true,
          renderedInInstitutionDetail: true,
          renderedInWorkspaceSidebar: true,
          authenticatedApiBytesMatch: true,
          anonymousApiStatus: 401,
          previousLogoRemovedStatus: 404,
        },
        screenshot: {
          jobId,
          resultId,
          checksum: screenshotChecksum,
          dimensions: { width: screenshotWidth, height: screenshotHeight },
          polledFromQueuedToCompleted: true,
          renderedViaAuthenticatedApi: true,
          directApiBytesMatch: true,
          anonymousApiStatus: 401,
          pollingStoppedAfterTerminal: true,
          jobSwitchReset: true,
          pollingStoppedAfterUnmount: true,
        },
        mcpCatalog: {
          connectionId,
          skillId,
          catalogPage: "/platform/skills",
          connectionDetailRendered: true,
          skillDetailRendered: true,
          searchRenderedFixture: true,
        },
      },
      null,
      2,
    ),
  );
} catch (error) {
  if (composeTouched) {
    const logs = compose(["logs", "--no-color", "--tail", "20", "platform-api", "platform-web"], {
      allowFailure: true,
      env: fullEnv,
    });
    if (logs.stdout) process.stderr.write(logs.stdout);
    if (logs.stderr) process.stderr.write(logs.stderr);
  }
  process.stderr.write(`${errorText(error)}\n`);
  process.exitCode = 1;
} finally {
  try {
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        reportCleanupFailure("close browser", error);
      }
    }
    if (s3) {
      try {
        s3.destroy();
      } catch (error) {
        reportCleanupFailure("destroy storage client", error);
      }
    }
    if (db) {
      try {
        await db.end();
      } catch (error) {
        reportCleanupFailure("close database client", error);
      }
    }
    runSyncCleanup();
  } finally {
    detachSignalHandlers();
  }
}
