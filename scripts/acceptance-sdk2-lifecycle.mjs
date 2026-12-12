/**
 * SDK 2.x lifecycle acceptance for the three institution MCP servers.
 *
 * Exercises discovery, UI resource reads, opener/tool calls, client session
 * close, an aborted in-flight submission, reconnection, reconciliation, and the
 * PPID pilot flow from form opener to official ticket and status lookup.
 *
 * Usage (isolated stack running):
 *   node scripts/acceptance-sdk2-lifecycle.mjs
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, PPID_MCP_BASE } from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}docs/evidence/mcp-apps-instansi-sdk-2`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const ACCESS_TOKEN_MIN_LENGTH = 32;

const checks = [];
function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`SDK2_LIFECYCLE_FAILED: ${name}`);
}

function target(name, base, token) {
  if (typeof token !== "string" || token.length < ACCESS_TOKEN_MIN_LENGTH) {
    throw new Error(`${name}: access token missing`);
  }
  return { name, base, token };
}

async function connect(target) {
  const client = new Client({ name: `sdk2-lifecycle-${target.name}`, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${target.base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${target.token}` } },
  });
  await client.connect(transport, { timeout: 20_000 });
  return { client, transport };
}

async function close(client, transport) {
  await client.close().catch(() => undefined);
  await transport.close().catch(() => undefined);
}

function envelope(result, label) {
  const value = result.structuredContent;
  if (!value || typeof value !== "object") throw new Error(`${label}: no structuredContent`);
  if (result.isError) throw new Error(`${label}: tool error`);
  if (value.success === false) {
    throw new Error(`${label}: ${value.error?.code ?? "ERROR"} ${value.error?.message ?? ""}`);
  }
  return value.data ?? value;
}

async function lifecycle(target) {
  const session = await connect(target);
  try {
    const tools = (await session.client.listTools()).tools;
    const resources = (await session.client.listResources()).resources;
    record(`${target.name}: discovery berhasil`, tools.length >= 8 && resources.length >= 4, {
      tools: tools.length,
      resources: resources.length,
    });

    const opener = tools.find((tool) => {
      const meta = tool._meta ?? {};
      return Boolean(meta["ui/resourceUri"] ?? meta.ui?.resourceUri);
    });
    record(`${target.name}: tool pembuka MCP App ditemukan`, Boolean(opener), {
      opener: opener?.name ?? null,
    });
    const openerMeta = opener._meta ?? {};
    const resourceUri = openerMeta["ui/resourceUri"] ?? openerMeta.ui?.resourceUri;
    record(`${target.name}: metadata resource UI lengkap`, typeof resourceUri === "string", {
      resourceUri,
    });

    const resource = await session.client.readResource({ uri: resourceUri });
    const content = resource.contents.find(
      (entry) => "text" in entry && typeof entry.text === "string",
    );
    record(
      `${target.name}: resource UI terbaca`,
      content?.mimeType === "text/html;profile=mcp-app" &&
        typeof content.text === "string" &&
        content.text.includes("<html"),
      { mimeType: content?.mimeType ?? null, bytes: content?.text?.length ?? 0 },
    );

    const opened = await session.client.callTool({ name: opener.name, arguments: {} });
    const openData = opened.structuredContent;
    record(
      `${target.name}: tool pembuka tidak bertransaksi`,
      openData?.status === "ready" && typeof openData?.resourceUri === "string",
      { status: openData?.status ?? null, view: openData?.view ?? null },
    );

    const readCall =
      target.name === "PPID"
        ? {
            name: "ppid.search_public_information",
            arguments: { decision: "all", page: 1, page_size: 1 },
          }
        : {
            name: tools.find((tool) => tool.name.endsWith("list_services"))?.name,
            arguments: {},
          };
    record(`${target.name}: tool baca tersedia`, typeof readCall.name === "string", {
      tool: readCall.name ?? null,
    });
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

async function pilotRecovery(target) {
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
    let ticket;
    const reconciled = envelope(
      await second.client.callTool({
        name: "ppid.reconcile_information_request",
        arguments: { idempotency_key: input.idempotency_key },
      }),
      "ppid reconcile after disconnect",
    );
    const recovered = reconciled.items?.find((item) => typeof item.ticket_number === "string");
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
      status.items?.some((item) => item.ticket_number === ticket),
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
  const targets = [
    target("PPID", PPID_MCP_BASE, env.PPID_MCP_ACCESS_TOKEN),
    target(
      "Dukcapil",
      `http://127.0.0.1:${env.DUKCAPIL_MCP_PORT ?? "8101"}`,
      env.DUKCAPIL_MCP_ACCESS_TOKEN,
    ),
    target(
      "DPMPTSP",
      `http://127.0.0.1:${env.DPMPTSP_MCP_PORT ?? "8201"}`,
      env.DPMPTSP_MCP_ACCESS_TOKEN,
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
  writeFileSync(`${EVIDENCE}/07-sdk2-lifecycle.json`, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`SUMMARY ${evidence.summary.passed} passed, ${evidence.summary.failed} failed`);
} catch (error) {
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(
    `${EVIDENCE}/07-sdk2-lifecycle.json`,
    `${JSON.stringify({ startedAt, checks, error: String(error) }, null, 2)}\n`,
  );
  throw error;
}
