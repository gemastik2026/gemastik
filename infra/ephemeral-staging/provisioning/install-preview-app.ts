import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

const DIRECTORY = path.join(homedir(), ".gemastik", "secrets", "preview");
const KEY_PATH = path.join(DIRECTORY, "preview-app.pem");
const METADATA_PATH = path.join(DIRECTORY, "preview-app.json");
const MAX_INPUT_BYTES = 256 * 1024;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} tidak valid`);
  }
  return value;
}

function atomicWrite(target: string, content: string): void {
  const temporary = `${target}.tmp-${String(process.pid)}-${String(Date.now())}`;
  let fd: number | undefined;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, content, { encoding: "utf8" });
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, target);
    chmodSync(target, 0o600);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        void 0;
      }
    }
    try {
      rmSync(temporary, { force: true });
    } catch {
      void 0;
    }
    throw error;
  }
}

function readInput(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    process.stdin.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buffer.length;
      if (total > MAX_INPUT_BYTES) {
        reject(new Error("Masukan kredensial preview terlalu besar"));
        return;
      }
      chunks.push(buffer);
    });
    process.stdin.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    process.stdin.on("error", (error: Error) => {
      reject(error);
    });
  });
}

async function main(): Promise<void> {
  const raw = await readInput();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Masukan kredensial preview bukan JSON valid");
  }
  if (!isRecord(parsed)) throw new Error("Masukan kredensial preview tidak valid");
  if (parsed["schemaVersion"] !== 1) throw new Error("schemaVersion tidak didukung");
  if (parsed["kind"] !== "preview") throw new Error("Jenis kredensial host bukan preview");
  const appId = positiveInteger(parsed["appId"], "appId");
  const installationId = positiveInteger(parsed["installationId"], "installationId");
  const repositoryId = positiveInteger(parsed["repositoryId"], "repositoryId");
  const repository = parsed["repository"];
  if (typeof repository !== "string" || !REPOSITORY_PATTERN.test(repository)) {
    throw new Error("repository tidak valid");
  }
  const privateKey = parsed["privateKey"];
  if (
    typeof privateKey !== "string" ||
    privateKey.length === 0 ||
    privateKey.length > 128 * 1024 ||
    !privateKey.includes("-----BEGIN ") ||
    !privateKey.includes("PRIVATE KEY-----")
  ) {
    throw new Error("Kunci privat preview tidak valid");
  }
  mkdirSync(DIRECTORY, { recursive: true, mode: 0o700 });
  chmodSync(DIRECTORY, 0o700);
  const keyContent = privateKey.endsWith("\n") ? privateKey : `${privateKey}\n`;
  const metadata = {
    schemaVersion: 1,
    kind: "preview",
    appId,
    installationId,
    repositoryId,
    repository,
    privateKeyPath: KEY_PATH,
  };
  atomicWrite(KEY_PATH, keyContent);
  atomicWrite(METADATA_PATH, JSON.stringify(metadata, null, 2) + "\n");
  process.stdout.write(
    JSON.stringify({ ok: true, keyPath: KEY_PATH, metadataPath: METADATA_PATH }) + "\n",
  );
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `[install-preview-app] ${error instanceof Error ? error.message : "Gagal menulis kredensial"}\n`,
  );
  process.exitCode = 1;
});
