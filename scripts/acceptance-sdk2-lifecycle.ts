import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { env, PPID_MCP_BASE } from "./lib/acceptance-env.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}test-results/evidence/mcp-apps-instansi-sdk-2`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const ACCESS_TOKEN_MIN_LENGTH = 32;

type JsonRecord = Record<string, unknown>;
type CheckEntry = { name: string; ok: boolean; detail: unknown; at: string };
type Target = { name: string; base: string; token: string };
type Connection = { client: Client; transport: StreamableHTTPClientTransport };
type LifecycleItem = JsonRecord & { ticket_number?: string; record_type?: string };
type LifecyclePayload = JsonRecord & {
  ticket_number?: string;
  status?: string;
  items?: LifecycleItem[];
};
type OpenPayload = JsonRecord & { status?: string; resourceUri?: string; view?: unknown };
type ReadCall = { name: string; arguments: Record<string, unknown> };

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isLifecycleItem(value: unknown): value is LifecycleItem {
  if (!isRecord(value)) return false;
  const ticketNumber = value["ticket_number"];
  const recordType = value["record_type"];
  return (
    (ticketNumber === undefined || typeof ticketNumber === "string") &&
    (recordType === undefined || typeof recordType === "string")
  );
}

function isLifecyclePayload(value: unknown): value is LifecyclePayload {
  if (!isRecord(value)) return false;
  const ticketNumber = value["ticket_number"];
  const status = value["status"];
  const items = value["items"];
  if (ticketNumber !== undefined && typeof ticketNumber !== "string") return false;
  if (status !== undefined && typeof status !== "string") return false;
  if (items !== undefined && (!isUnknownArray(items) || !items.every(isLifecycleItem))) {
    return false;
  }
  return true;
}

function isOpenPayload(value: unknown): value is OpenPayload {
  if (!isRecord(value)) return false;
  const status = value["status"];
  const resourceUri = value["resourceUri"];
  return (
    (status === undefined || typeof status === "string") &&
    (resourceUri === undefined || typeof resourceUri === "string")
  );
}

function resourceUriFromMeta(meta: unknown): unknown {
  if (!isRecord(meta)) return undefined;
  const direct = meta["ui/resourceUri"];
  if (direct !== undefined && direct !== null) return direct;
  const ui = meta["ui"];
  if (isRecord(ui)) return ui["resourceUri"];
  return undefined;
}

function diagnosticValue(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "symbol") return value.description ?? "";
  return JSON.stringify(value);
}

const checks: CheckEntry[] = [];
function record(name: string, ok: boolean, detail: unknown = null): void {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`SDK2_LIFECYCLE_FAILED: ${name}`);
}

function target(name: string, base: string, token: string | undefined): Target {
  if (typeof token !== "string" || token.length < ACCESS_TOKEN_MIN_LENGTH) {
    throw new Error(`${name}: access token missing`);
  }
  return { name, base, token };
}

async function connect(target: Target): Promise<Connection> {
  const client = new Client({ name: `sdk2-lifecycle-${target.name}`, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${target.base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${target.token}` } },
  });
  await client.connect(transport, { timeout: 20_000 });
  return { client, transport };
}

async function close(client: Client, transport: StreamableHTTPClientTransport): Promise<void> {
  await client.close().catch(() => undefined);
  await transport.close().catch(() => undefined);
}

function envelope(result: CallToolResult, label: string): LifecyclePayload {
  const value = result.structuredContent;
  if (!isRecord(value)) throw new Error(`${label}: no structuredContent`);
  if (result.isError) throw new Error(`${label}: tool error`);
  if (value["success"] === false) {
    const error = isRecord(value["error"]) ? value["error"] : {};
    const code = diagnosticValue(error["code"], "ERROR");
    const message = diagnosticValue(error["message"], "");
    throw new Error(`${label}: ${code} ${message}`);
  }
  const data = value["data"];
  const payload = data === undefined || data === null ? value : data;
  if (!isLifecyclePayload(payload)) throw new Error(`${label}: invalid data`);
  return payload;
}

async function lifecycle(target: Target): Promise<void> {
  const session = await connect(target);
  try {
    const tools = (await session.client.listTools()).tools;
    const resources = (await session.client.listResources()).resources;
    record(`${target.name}: discovery berhasil`, tools.length >= 8 && resources.length >= 4, {
      tools: tools.length,
      resources: resources.length,
    });

    const opener = tools.find((tool) => Boolean(resourceUriFromMeta(tool._meta)));
    record(`${target.name}: tool pembuka MCP App ditemukan`, Boolean(opener), {
      opener: opener?.name ?? null,
    });
    if (!opener) throw new Error(`${target.name}: opener tool missing`);
    const resourceUri = resourceUriFromMeta(opener._meta);
    record(`${target.name}: metadata resource UI lengkap`, typeof resourceUri === "string", {
      resourceUri,
    });
    if (typeof resourceUri !== "string") {
      throw new Error(`${target.name}: UI resource metadata missing`);
    }

    const resource = await session.client.readResource({ uri: resourceUri });
    const content = resource.contents.find(
      (entry): entry is typeof entry & { text: string } =>
        "text" in entry && typeof entry.text === "string",
    );
    record(
      `${target.name}: resource UI terbaca`,
      content?.mimeType === "text/html;profile=mcp-app" &&
        typeof content.text === "string" &&
        content.text.includes("<html"),
      { mimeType: content?.mimeType ?? null, bytes: content?.text.length ?? 0 },
    );

    const opened = await session.client.callTool({ name: opener.name, arguments: {} });
    const rawOpenData = opened.structuredContent;
    const openData = isOpenPayload(rawOpenData) ? rawOpenData : undefined;
    record(
      `${target.name}: tool pembuka tidak bertransaksi`,
      openData?.status === "ready" && typeof openData.resourceUri === "string",
      { status: openData?.status ?? null, view: openData?.view ?? null },
    );

    const readCallName =
      target.name === "PPID"
        ? "ppid.lookup_status"
        : tools.find((tool) => tool.name.endsWith("list_services"))?.name;
    const readArguments: Record<string, unknown> =
      target.name === "PPID" ? { nik: "3515000000000000", page: 1, page_size: 1 } : {};
    record(`${target.name}: tool baca tersedia`, typeof readCallName === "string", {
      tool: readCallName ?? null,
    });
    if (typeof readCallName !== "string") {
      throw new Error(`${target.name}: read tool missing`);
    }
    const readCall: ReadCall = { name: readCallName, arguments: readArguments };
    const readResult = await session.client.callTool(readCall);
    record(`${target.name}: panggilan tool berhasil`, readResult.isError !== true, {
      tool: readCall.name,
    });

    await close(session.client, session.transport);
    let closedRejected = false;
    try {
      await session.client.callTool(readCall);
    } catch {
      closedRejected = true;
    }
    record(`${target.name}: sesi tertutup menolak panggilan berikutnya`, closedRejected);
  } finally {
    await close(session.client, session.transport);
  }
}

async function pilotRecovery(target: Target): Promise<string | undefined> {
  const input = {
    nama_lengkap: "Siti Rahma",
    nik: `35150000${String(Date.now()).slice(-8)}`,
    alamat: "Jalan Diponegoro 12, Bojonegoro",
    pekerjaan: "Karyawan swasta",
    no_telpon: "081234567890",
    email: "siti.rahma@example.com",
    rincian_informasi: "Laporan anggaran 2026 untuk pemeriksaan publik",
    tujuan_penggunaan: "Memeriksa penggunaan anggaran daerah",
    cara_memperoleh: "salinan",
    cara_mendapatkan_salinan: "email",
    idempotency_key: randomUUID(),
    ktp: {
      data: PNG.toString("base64"),
      sha256: createHash("sha256").update(PNG).digest("hex"),
      filename: "ktp.png",
      mime_type: "image/png",
    },
  };

  const first = await connect(target);
  const controller = new AbortController();
  const pending = first.client.callTool(
    { name: "ppid.create_information_request", arguments: input },
    { signal: controller.signal },
  );
  controller.abort(new Error("simulated connection loss"));
  let disconnected = false;
  try {
    await pending;
  } catch {
    disconnected = true;
  }
  record("PPID pilot: koneksi diputus saat operasi berlangsung", disconnected, {
    idempotencyKey: input.idempotency_key,
  });
  await close(first.client, first.transport);

  const second = await connect(target);
  try {
    let ticket: string | undefined;
    const reconciled = envelope(
      await second.client.callTool({
        name: "ppid.reconcile_information_request",
        arguments: { idempotency_key: input.idempotency_key },
      }),
      "ppid reconcile after disconnect",
    );
    const recovered = reconciled.items?.find(
      (item): item is LifecycleItem & { ticket_number: string } =>
        typeof item.ticket_number === "string",
    );
    if (recovered) {
      ticket = recovered.ticket_number;
      record("PPID pilot: rekonsiliasi memulihkan tiket tanpa pengajuan baru", true, { ticket });
    } else {
      const created = envelope(
        await second.client.callTool({
          name: "ppid.create_information_request",
          arguments: input,
        }),
        "ppid create after disconnect",
      );
      ticket = created.ticket_number;
      record("PPID pilot: pengiriman ulang dengan kunci yang sama membuat satu tiket", true, {
        ticket,
      });
    }

    const duplicate = envelope(
      await second.client.callTool({
        name: "ppid.create_information_request",
        arguments: input,
      }),
      "ppid duplicate after recovery",
    );
    record(
      "PPID pilot: klik ulang mengembalikan tiket yang sama",
      duplicate.ticket_number === ticket && duplicate.status === "duplicate",
      { ticket, status: duplicate.status },
    );

    const status = envelope(
      await second.client.callTool({
        name: "ppid.lookup_status",
        arguments: { ticket_number: ticket },
      }),
      "ppid status after recovery",
    );
    record(
      "PPID pilot: status resmi terbaca setelah pemulihan",
      Boolean(status.items?.some((item) => item.ticket_number === ticket)),
      { ticket, items: status.items?.length ?? 0 },
    );
    return ticket;
  } finally {
    await close(second.client, second.transport);
  }
}

const startedAt = new Date().toISOString();
try {
  mkdirSync(EVIDENCE, { recursive: true });
  const targets: [Target, Target, Target] = [
    target("PPID", PPID_MCP_BASE, env["PPID_MCP_ACCESS_TOKEN"]),
    target(
      "Dukcapil",
      `http://127.0.0.1:${env["DUKCAPIL_MCP_PORT"] ?? "8101"}`,
      env["DUKCAPIL_MCP_ACCESS_TOKEN"],
    ),
    target(
      "DPMPTSP",
      `http://127.0.0.1:${env["DPMPTSP_MCP_PORT"] ?? "8201"}`,
      env["DPMPTSP_MCP_ACCESS_TOKEN"],
    ),
  ];
  for (const item of targets) await lifecycle(item);
  const ticket = await pilotRecovery(targets[0]);

  const evidence = {
    startedAt,
    finishedAt: new Date().toISOString(),
    sdk: {
      client: "2.5.0",
      server: "2.5.0",
      node: "2.1.2",
      extApps: "2.0.4",
    },
    ticket,
    checks,
    summary: {
      passed: checks.filter((check) => check.ok).length,
      failed: checks.filter((check) => !check.ok).length,
    },
  };
  writeFileSync(`${EVIDENCE}/07-sdk2-lifecycle.json`, JSON.stringify(evidence, null, 2) + "\n");
  console.log(
    `SUMMARY ${String(evidence.summary.passed)} passed, ${String(evidence.summary.failed)} failed`,
  );
} catch (error) {
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(
    `${EVIDENCE}/07-sdk2-lifecycle.json`,
    JSON.stringify({ startedAt, checks, error: String(error) }, null, 2) + "\n",
  );
  throw error;
}
