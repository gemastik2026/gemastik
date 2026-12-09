import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type RealPpidApi = {
  baseUrl: string;
  token: string;
  close(): Promise<void>;
};

function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => {
        resolve(port);
      });
    });
    server.on("error", reject);
  });
}

function randomToken(length: number): string {
  const chars = "abcdef0123456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

function redactToken(text: string, token: string): string {
  return token ? text.split(token).join("<REDACTED>") : text;
}

async function waitForHealth(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: string = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`FastAPI did not become healthy within ${timeoutMs}ms: ${lastError}`);
}

export async function startRealPpidApi(): Promise<RealPpidApi> {
  const port = await reservePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ppid-real-test-"));
  const dbPath = path.join(tmpDir, "test.db");
  const uploadDir = path.join(tmpDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const token = randomToken(32);
  const secretKey = randomToken(32);

  const apiDir = path.resolve(__dirname, "../../../api");
  const pythonBin = path.resolve(apiDir, ".venv/bin/python");

  if (!fs.existsSync(pythonBin)) {
    throw new Error(`Python venv not found at ${pythonBin}. Run the API setup first.`);
  }

  const env: Record<string, string> = {
    DATABASE_URL: `sqlite:///${dbPath}`,
    SECRET_KEY: secretKey,
    ENVIRONMENT: "test",
    CORS_ORIGINS: "http://testserver",
    PPID_INTEGRATION_TOKEN: token,
    UPLOAD_DIR: uploadDir,
    PYTHONUNBUFFERED: "1",
  };

  const child: ChildProcess = spawn(
    pythonBin,
    [
      "-m",
      "uvicorn",
      "app.main:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--log-level",
      "error",
    ],
    {
      cwd: apiDir,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stderrBuf = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString();
  });

  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForHealth(baseUrl, 10_000);
  } catch (err) {
    child.kill();
    const msg = err instanceof Error ? err.message : String(err);
    const stderrText = redactToken(stderrBuf, token);
    throw new Error(`${msg}\nstderr:\n${stderrText}`);
  }

  return {
    baseUrl,
    token,
    async close() {
      child.kill();
      await new Promise<void>((resolve) =>
        child.on("exit", () => {
          resolve();
        }),
      );
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    },
  };
}
