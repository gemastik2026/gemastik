#!/usr/bin/env node

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const root = path.resolve(import.meta.dirname, "..");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

type ToolData = Record<string, unknown>;
interface Check {
  name: string;
  ok: boolean;
  detail: unknown;
  at: string;
}
const checks: Check[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`CROSS_PLANE_FAILED: ${name}`);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Unable to resolve loopback port"));
        return;
      }
      const { port } = address;
      server.close(() => {
        resolve(port);
      });
    });
    server.on("error", reject);
  });
}

function repoBinary(name: string): string {
  return process.platform === "win32" ? `${name}.cmd` : name;
}

interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

function run(command: string, args: string[], options: RunOptions = {}): void {
  const optionsLocal = {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: "inherit" as const,
  };
  const isWindowsScript = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  const result = isWindowsScript
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", command, ...args], optionsLocal)
    : spawnSync(command, args, optionsLocal);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${String(result.status)}`);
  }
}

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `HTTP ${String(response.status)}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`${url} did not become ready: ${lastError}`);
}

interface StartedProcess {
  child: ChildProcess;
  stderrText: string;
}

function start(command: string, args: string[], options: RunOptions): StartedProcess {
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: "inherit",
  });
  return { child, stderrText: "" };
}

async function connect(base: string, token: string) {
  const client = new Client({ name: "cross-plane", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport, { timeout: 20_000 });
  return { client, transport };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function envelope(
  result: { structuredContent?: unknown; isError?: boolean | undefined },
  label: string,
): ToolData {
  const value = result.structuredContent;
  if (!isRecord(value) || value["success"] === false) {
    let code = "no structuredContent";
    if (isRecord(value) && isRecord(value["error"]) && typeof value["error"]["code"] === "string") {
      code = value["error"]["code"];
    }
    throw new Error(`${label}: ${code}`);
  }
  if (result.isError) throw new Error(`${label}: tool error`);
  const data = value["data"];
  if (!isRecord(data)) throw new Error(`${label}: no structured data`);
  return data;
}

const temp = mkdtempSync(path.join(os.tmpdir(), "instansi-cross-"));
const children: ChildProcess[] = [];
const startedAt = new Date().toISOString();

try {
  const dukcapilDir = path.join(temp, "dukcapil");
  const dpmptspDir = path.join(temp, "dpmptsp");
  mkdirSync(dukcapilDir, { recursive: true });
  mkdirSync(dpmptspDir, { recursive: true });
  const dukcapilApiPort = await freePort();
  const dukcapilMcpPort = await freePort();
  const dpmptspApiPort = await freePort();
  const dpmptspMcpPort = await freePort();
  const dukcapilIntegrationToken = randomBytes(24).toString("hex");
  const dpmptspIntegrationToken = randomBytes(24).toString("hex");
  const dukcapilMcpToken = randomBytes(24).toString("hex");
  const dpmptspMcpToken = randomBytes(24).toString("hex");

  run(repoBinary("npm"), [
    "run",
    "build",
    "--workspace",
    "@gemastik/dukcapil-api",
    "--workspace",
    "@gemastik/dukcapil-mcp-server",
    "--workspace",
    "@gemastik/dpmptsp-api",
    "--workspace",
    "@gemastik/dpmptsp-mcp-server",
  ]);

  const dukcapilApi = start("node", ["dist/main.js"], {
    cwd: path.join(root, "systems", "dukcapil", "api"),
    env: {
      NODE_ENV: "test",
      API_PORT: String(dukcapilApiPort),
      DUKCAPIL_DATABASE_URL: `sqlite:///${path.join(dukcapilDir, "dukcapil.db")}`,
      DUKCAPIL_DOCUMENT_STORAGE_DIR: path.join(dukcapilDir, "documents"),
      DUKCAPIL_INTEGRATION_TOKEN: dukcapilIntegrationToken,
      DUKCAPIL_ADMIN_USERNAME: "admin-cross",
      DUKCAPIL_ADMIN_PASSWORD: "admin-cross-password",
      DUKCAPIL_SESSION_SECRET: randomBytes(24).toString("hex"),
      DUKCAPIL_ADMIN_ORIGINS: `http://localhost:${String(dukcapilApiPort)}`,
    },
  });
  children.push(dukcapilApi.child);
  const dpmptspApi = start("node", ["dist/main.js"], {
    cwd: path.join(root, "systems", "dpmptsp", "api"),
    env: {
      NODE_ENV: "test",
      PORT: String(dpmptspApiPort),
      DATABASE_URL: `sqlite:///${path.join(dpmptspDir, "dpmptsp.db")}`,
      DPMPTSP_DOCUMENT_STORAGE_DIR: path.join(dpmptspDir, "documents"),
      DPMPTSP_INTEGRATION_TOKEN: dpmptspIntegrationToken,
      DPMPTSP_ADMIN_USERNAME: "admin-cross",
      DPMPTSP_ADMIN_PASSWORD: "admin-cross-password",
      DPMPTSP_SESSION_SECRET: randomBytes(24).toString("hex"),
      DPMPTSP_ADMIN_ORIGINS: `http://localhost:${String(dpmptspApiPort)}`,
    },
  });
  children.push(dpmptspApi.child);
  await waitFor(`http://127.0.0.1:${String(dukcapilApiPort)}/api/health`, 20_000).catch(
    (error: unknown) => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nDukcapil API stderr:\n${dukcapilApi.stderrText}`,
      );
    },
  );
  await waitFor(`http://127.0.0.1:${String(dpmptspApiPort)}/api/health`, 20_000).catch(
    (error: unknown) => {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nDPMPTSP API stderr:\n${dpmptspApi.stderrText}`,
      );
    },
  );

  const dukcapilMcp = start("node", ["dist/main.js"], {
    cwd: path.join(root, "systems", "dukcapil", "mcp-server"),
    env: {
      DUKCAPIL_MCP_PORT: String(dukcapilMcpPort),
      DUKCAPIL_MCP_ACCESS_TOKEN: dukcapilMcpToken,
      DUKCAPIL_MCP_ALLOWED_ORIGINS: "",
      DUKCAPIL_MCP_RATE_LIMIT_PER_MINUTE: "1000",
      DUKCAPIL_API_INTERNAL_URL: `http://127.0.0.1:${String(dukcapilApiPort)}`,
      DUKCAPIL_INTEGRATION_TOKEN: dukcapilIntegrationToken,
    },
  });
  children.push(dukcapilMcp.child);
  const dpmptspMcp = start("node", ["dist/main.js"], {
    cwd: path.join(root, "systems", "dpmptsp", "mcp-server"),
    env: {
      DPMPTSP_MCP_PORT: String(dpmptspMcpPort),
      DPMPTSP_MCP_ACCESS_TOKEN: dpmptspMcpToken,
      DPMPTSP_MCP_ALLOWED_ORIGINS: "",
      DPMPTSP_MCP_RATE_LIMIT_PER_MINUTE: "1000",
      DPMPTSP_API_INTERNAL_URL: `http://127.0.0.1:${String(dpmptspApiPort)}`,
      DPMPTSP_INTEGRATION_TOKEN: dpmptspIntegrationToken,
    },
  });
  children.push(dpmptspMcp.child);
  await waitFor(`http://127.0.0.1:${String(dukcapilMcpPort)}/readyz`, 20_000);
  await waitFor(`http://127.0.0.1:${String(dpmptspMcpPort)}/readyz`, 20_000);

  const dukcapil = await connect(`http://127.0.0.1:${String(dukcapilMcpPort)}`, dukcapilMcpToken);
  const dpmptsp = await connect(`http://127.0.0.1:${String(dpmptspMcpPort)}`, dpmptspMcpToken);
  try {
    const doc = (field_key: string, bytes: Buffer, mime_type: string) => ({
      field_key,
      filename: field_key,
      mime_type,
      size_bytes: bytes.length,
      data: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    const nik = `35150000${String(Date.now()).slice(-8)}`;
    const dukKey = randomUUID();
    const dukArguments = {
      payload: {
        nik,
        family_card_number: `35150000${String(Date.now()).slice(-8)}`,
        full_name: "Ayu Lestari",
        address: "Jalan Veteran 8, Bojonegoro",
        reason: "new",
      },
      documents: [doc("family_card", PNG, "image/png")],
      idempotency_key: dukKey,
    };
    const dukFirst = envelope(
      await dukcapil.client.callTool({ name: "dukcapil.submit_e_ktp", arguments: dukArguments }),
      "dukcapil submit",
    );
    const dukSecond = envelope(
      await dukcapil.client.callTool({ name: "dukcapil.submit_e_ktp", arguments: dukArguments }),
      "dukcapil duplicate",
    );
    const dukStatus = envelope(
      await dukcapil.client.callTool({
        name: "dukcapil.get_application_status",
        arguments: { nik, page: 1, page_size: 10 },
      }),
      "dukcapil status",
    );
    record(
      "Dukcapil lintas proses: satu tiket per kunci idempotensi",
      dukFirst["ticket_number"] === dukSecond["ticket_number"] &&
        dukSecond["status"] === "duplicate" &&
        dukStatus["total_items"] === 1,
      { ticket: dukFirst["ticket_number"], total: dukStatus["total_items"] },
    );

    const dpmNik = `35150000${String(Date.now() + 1).slice(-8)}`;
    const dpmKey = randomUUID();
    const dpmArguments = {
      payload: {
        applicant_name: "Budi Santoso",
        applicant_type: "individual",
        project_title: "Pelayanan publik",
        location: "Bojonegoro",
        start_date: "2026-01-10",
        end_date: "2026-02-10",
        nik: dpmNik,
      },
      documents: [
        doc("research_letter", PDF, "application/pdf"),
        doc("proposal", PDF, "application/pdf"),
      ],
      idempotency_key: dpmKey,
    };
    const dpmFirst = envelope(
      await dpmptsp.client.callTool({
        name: "dpmptsp.submit_research_clearance",
        arguments: dpmArguments,
      }),
      "dpmptsp submit",
    );
    const dpmSecond = envelope(
      await dpmptsp.client.callTool({
        name: "dpmptsp.submit_research_clearance",
        arguments: dpmArguments,
      }),
      "dpmptsp duplicate",
    );
    const dpmStatus = envelope(
      await dpmptsp.client.callTool({
        name: "dpmptsp.get_application_status",
        arguments: { ticket_number: dpmFirst["ticket_number"] },
      }),
      "dpmptsp status",
    );
    record(
      "DPMPTSP lintas proses: satu tiket per kunci idempotensi",
      dpmFirst["ticket_number"] === dpmSecond["ticket_number"] &&
        dpmSecond["status"] === "duplicate" &&
        dpmStatus["total_items"] === 1,
      { ticket: dpmFirst["ticket_number"], total: dpmStatus["total_items"] },
    );

    record(
      "Database SQLite terpisah benar-benar ditulis",
      statSync(path.join(dukcapilDir, "dukcapil.db")).size > 0 &&
        statSync(path.join(dpmptspDir, "dpmptsp.db")).size > 0,
      {
        dukcapilBytes: statSync(path.join(dukcapilDir, "dukcapil.db")).size,
        dpmptspBytes: statSync(path.join(dpmptspDir, "dpmptsp.db")).size,
      },
    );
  } finally {
    await dukcapil.client.close().catch(() => undefined);
    await dukcapil.transport.close().catch(() => undefined);
    await dpmptsp.client.close().catch(() => undefined);
    await dpmptsp.transport.close().catch(() => undefined);
  }

  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    checks,
    summary: {
      passed: checks.filter((check) => check.ok).length,
      failed: checks.filter((check) => !check.ok).length,
    },
  };
  mkdirSync(path.join(root, "test-results"), { recursive: true });
  writeFileSync(
    path.join(root, "test-results", "instansi-cross-plane.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(
    `SUMMARY ${String(summary.summary.passed)} passed, ${String(summary.summary.failed)} failed`,
  );
} finally {
  for (const child of children) child.kill();
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.error(`cleanup skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
}
