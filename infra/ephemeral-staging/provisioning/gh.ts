import { spawn } from "node:child_process";
import { fail, isRecord } from "../scripts/lib/contracts.ts";

export interface GhCall {
  readonly args: readonly string[];
  readonly input?: string | Buffer;
  readonly secret?: string | Buffer;
}

export interface GhCommandResult {
  readonly stdout: string;
  readonly stderr: string;
}

export type RunGh = (call: GhCall) => Promise<GhCommandResult>;

interface ReadableStreamLike {
  on(event: "data", listener: (chunk: unknown) => void): unknown;
}

interface WritableStreamLike {
  end(chunk?: string | Buffer): unknown;
}

export interface GhChildProcessLike {
  readonly stdout: ReadableStreamLike | null;
  readonly stderr: ReadableStreamLike | null;
  readonly stdin: WritableStreamLike | null;
  onError(listener: (error: unknown) => void): unknown;
  onClose(listener: (code: number | null) => void): unknown;
  kill(): unknown;
}

export interface SpawnOptionsLike {
  readonly env: NodeJS.ProcessEnv;
  readonly shell: false;
  readonly windowsHide: true;
  readonly stdio: ["pipe", "pipe", "pipe"];
}

export type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsLike,
) => GhChildProcessLike;

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: SpawnOptionsLike,
): GhChildProcessLike {
  const child = spawn(command, args, options);
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    stdin: child.stdin,
    onError(listener: (error: unknown) => void): unknown {
      return child.on("error", listener);
    },
    onClose(listener: (code: number | null) => void): unknown {
      return child.on("close", listener);
    },
    kill(): unknown {
      return child.kill();
    },
  };
}

export interface RunGhCommandOptions extends GhCall {
  readonly spawnImpl?: SpawnImpl;
  readonly command?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

interface VerifyEnvironmentBranchPoliciesInput {
  readonly repository: unknown;
  readonly environments: unknown;
  readonly runGh?: RunGh;
}

export interface WrittenCredential {
  readonly kind: "variable" | "secret";
  readonly name: string;
  readonly environment: string;
}

interface StoreAppCredentialsInput {
  readonly app: unknown;
  readonly appId: unknown;
  readonly installationId: unknown;
  readonly privateKey: unknown;
  readonly settingsRepository: unknown;
  readonly verified?: unknown;
  readonly runGh?: RunGh;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return isUnknownArray(value) && value.every((entry) => typeof entry === "string");
}

function failEnvironmentPolicy(message: string): never {
  const error = Object.assign(new Error(message), { code: "ENVIRONMENT_POLICY" });
  throw error;
}

function parseGhApiJson(result: unknown, label: string): Record<string, unknown> {
  if (!isRecord(result) || typeof result["stdout"] !== "string") {
    failEnvironmentPolicy(`${label} tidak valid`);
  }
  const text = result["stdout"];
  if (text.trim().length === 0) failEnvironmentPolicy(`${label} tidak valid`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    failEnvironmentPolicy(`${label} tidak valid`);
  }
  if (!isRecord(parsed)) failEnvironmentPolicy(`${label} tidak valid`);
  return parsed;
}

export async function verifyEnvironmentBranchPolicies({
  repository,
  environments,
  runGh = runGhCommand,
}: VerifyEnvironmentBranchPoliciesInput): Promise<string[]> {
  if (!isUnknownArray(environments)) failEnvironmentPolicy("Daftar environment gate tidak valid");
  if (environments.length === 0) return [];
  if (typeof repository !== "string") failEnvironmentPolicy("Repo environment gate tidak valid");
  const parts = repository.split("/");
  if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
    failEnvironmentPolicy("Repo environment gate tidak valid");
  }
  const owner = parts[0];
  const repo = parts[1];
  if (!owner || !repo) failEnvironmentPolicy("Repo environment gate tidak valid");
  const verified: string[] = [];
  const seen = new Set<string>();
  for (const environment of environments) {
    if (typeof environment !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(environment)) {
      failEnvironmentPolicy("Nama environment gate tidak valid");
    }
    if (seen.has(environment)) failEnvironmentPolicy(`Environment gate duplikat: ${environment}`);
    seen.add(environment);
    const environmentPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/environments/${encodeURIComponent(environment)}`;
    const environmentData = parseGhApiJson(
      await runGh({ args: ["api", "--method", "GET", environmentPath] }),
      `Respons environment ${environment}`,
    );
    if (environmentData["name"] !== undefined && environmentData["name"] !== environment) {
      failEnvironmentPolicy(`Nama environment ${environment} tidak sesuai`);
    }
    const policySetting = environmentData["deployment_branch_policy"];
    if (
      !isRecord(policySetting) ||
      policySetting["protected_branches"] !== false ||
      policySetting["custom_branch_policies"] !== true
    ) {
      failEnvironmentPolicy(
        `Environment ${environment} wajib memakai kebijakan branch khusus, bukan all atau protected branches`,
      );
    }
    const policies = parseGhApiJson(
      await runGh({
        args: [
          "api",
          "--method",
          "GET",
          `${environmentPath}/deployment-branch-policies?per_page=100`,
        ],
      }),
      `Respons kebijakan branch ${environment}`,
    );
    if (policies["total_count"] !== 1) {
      failEnvironmentPolicy(
        `Environment ${environment} wajib memiliki tepat satu kebijakan branch`,
      );
    }
    const branchPolicies = policies["branch_policies"];
    if (!isUnknownArray(branchPolicies) || branchPolicies.length !== 1) {
      failEnvironmentPolicy(
        `Environment ${environment} wajib memiliki tepat satu kebijakan branch`,
      );
    }
    const branchPolicy = branchPolicies[0];
    if (
      !isRecord(branchPolicy) ||
      branchPolicy["type"] !== "branch" ||
      branchPolicy["name"] !== "main"
    ) {
      failEnvironmentPolicy(`Environment ${environment} wajib memiliki kebijakan branch main saja`);
    }
    verified.push(environment);
  }
  return verified;
}

function redact(text: unknown, secret: unknown): string {
  let result = typeof text === "string" ? text : Buffer.isBuffer(text) ? text.toString("utf8") : "";
  if (Buffer.isBuffer(secret)) {
    const value = secret.toString("utf8");
    if (value.length > 0) result = result.split(value).join("[REDACTED]");
  } else if (typeof secret === "string" && secret.length > 0) {
    result = result.split(secret).join("[REDACTED]");
  }
  return result.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]",
  );
}

function chunkToText(chunk: unknown): string {
  if (typeof chunk === "string") return chunk;
  if (Buffer.isBuffer(chunk)) return chunk.toString("utf8");
  return String(chunk);
}

export function runGhCommand({
  args,
  input,
  spawnImpl = defaultSpawn,
  command = "gh",
  env = process.env,
  secret,
  timeoutMs = 60_000,
}: RunGhCommandOptions): Promise<GhCommandResult> {
  if (!isStringArray(args)) {
    return Promise.reject(new Error("Argumen gh tidak valid"));
  }
  if (
    args.some((arg) => arg === "--body" || arg === "-b" || arg === "--env-file" || arg === "-f")
  ) {
    return Promise.reject(new Error("Nilai gh tidak boleh dikirim lewat argumen atau env-file"));
  }
  if (typeof secret !== "undefined") {
    const secretText = Buffer.isBuffer(secret) ? secret.toString("utf8") : secret;
    if (args.some((arg) => arg.includes(secretText))) {
      return Promise.reject(new Error("Nilai rahasia tidak boleh muncul pada argumen gh"));
    }
  }
  return new Promise((resolve, reject) => {
    let child: GhChildProcessLike;
    try {
      child = spawnImpl(command, args, {
        env,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      reject(new Error("Program gh tidak dapat dijalankan"));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve({ stdout, stderr });
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        finish(new Error("Waktu eksekusi gh habis"));
        return;
      }
      finish(new Error("Perintah gh melebihi batas waktu"));
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 64 * 1024) stdout += chunkToText(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunkToText(chunk);
    });
    child.onError(() => {
      finish(new Error("Program gh tidak dapat dijalankan"));
    });
    child.onClose((code) => {
      if (code !== 0) {
        const detail = redact(stderr || stdout, secret).trim();
        finish(
          new Error(`Perintah gh gagal dengan kode ${String(code)}${detail ? `: ${detail}` : ""}`),
        );
        return;
      }
      finish(null);
    });
    try {
      if (!child.stdin) throw new Error("stdin tidak tersedia");
      child.stdin.end(input);
    } catch {
      finish(new Error("Gagal mengirim input ke gh"));
    }
  });
}

function requirePositiveId(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${label} tidak valid`);
  }
  return value;
}

function requirePem(privateKey: unknown): Buffer {
  if (!Buffer.isBuffer(privateKey) || privateKey.length === 0) {
    fail("Kunci privat App wajib tersedia untuk disimpan");
  }
  const text = privateKey.toString("utf8");
  if (!text.includes("-----BEGIN") || !text.includes("PRIVATE KEY-----")) {
    fail("Kunci privat App tidak valid");
  }
  return privateKey;
}

export async function storeAppCredentials({
  app,
  appId,
  installationId,
  privateKey,
  settingsRepository,
  verified,
  runGh = runGhCommand,
}: StoreAppCredentialsInput): Promise<{ readonly written: WrittenCredential[] }> {
  if (
    !isRecord(app) ||
    typeof app["variablePrefix"] !== "string" ||
    typeof app["secretName"] !== "string"
  ) {
    fail("Definisi App untuk penyimpanan kredensial tidak valid");
  }
  if (app["hostOnly"]) {
    fail("Kredensial App verifier host-only tidak boleh disimpan ke environment GitHub Actions");
  }
  const repository = app["repository"];
  if (
    !isRecord(repository) ||
    typeof repository["name"] !== "string" ||
    typeof repository["fullName"] !== "string" ||
    repository["private"] !== false
  ) {
    fail("Target repo App untuk penyimpanan kredensial tidak valid atau bukan repo publik");
  }
  const repositoryFullName = repository["fullName"];
  const repositoryId = repository["id"];
  if (
    typeof settingsRepository !== "string" ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(settingsRepository)
  ) {
    fail("Repo pengaturan environment tidak valid");
  }
  if (settingsRepository.toLowerCase() !== repositoryFullName.toLowerCase()) {
    fail("Repo pengaturan environment harus sama dengan target repo App");
  }
  requirePositiveId(appId, "ID App");
  requirePositiveId(installationId, "ID instalasi App");
  const keyBuffer = requirePem(privateKey);
  if (!isUnknownArray(app["environments"]) || app["environments"].length === 0) {
    fail("Environment App wajib tersedia");
  }
  const environments = app["environments"];
  const variableNames = app["variableNames"];
  if (
    !isRecord(variableNames) ||
    typeof variableNames["appId"] !== "string" ||
    typeof variableNames["installationId"] !== "string"
  ) {
    fail("Definisi App untuk penyimpanan kredensial tidak valid");
  }
  const variableAppId = variableNames["appId"];
  const variableInstallationId = variableNames["installationId"];
  if (verified !== undefined) {
    if (!isRecord(verified)) {
      fail("Identitas hasil verifikasi tidak cocok dengan target operasi tulis");
    }
    const verifiedRepository = verified["repository"];
    const verifiedRepositoryId = verified["repositoryId"];
    if (
      verified["appId"] !== appId ||
      verified["installationId"] !== installationId ||
      typeof verifiedRepository !== "string" ||
      verifiedRepository.toLowerCase() !== repositoryFullName.toLowerCase() ||
      typeof verifiedRepositoryId !== "number" ||
      !Number.isSafeInteger(verifiedRepositoryId) ||
      verifiedRepositoryId <= 0 ||
      (repositoryId !== undefined && verifiedRepositoryId !== repositoryId)
    ) {
      fail("Identitas hasil verifikasi tidak cocok dengan target operasi tulis");
    }
  }
  await verifyEnvironmentBranchPolicies({
    repository: repositoryFullName,
    environments,
    runGh,
  });
  const written: WrittenCredential[] = [];
  for (const environment of environments) {
    if (typeof environment !== "string" || environment.length === 0) {
      fail("Nama environment App tidak valid");
    }
    const scope = ["--repo", settingsRepository, "--env", environment];
    await runGh({
      args: ["variable", "set", variableAppId, ...scope],
      input: String(appId),
    });
    written.push({ kind: "variable", name: variableAppId, environment });
    await runGh({
      args: ["variable", "set", variableInstallationId, ...scope],
      input: String(installationId),
    });
    written.push({ kind: "variable", name: variableInstallationId, environment });
    await runGh({
      args: ["secret", "set", app["secretName"], ...scope],
      input: keyBuffer,
      secret: keyBuffer,
    });
    written.push({ kind: "secret", name: app["secretName"], environment });
  }
  return { written };
}
