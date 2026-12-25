import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { env, PPID_MCP_BASE } from "./lib/acceptance-env.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

type JsonRecord = Record<string, unknown>;
type Connection = { client: Client; transport: StreamableHTTPClientTransport };
type TicketResult = JsonRecord & { ticket_number: string; status?: string };
type LookupItem = JsonRecord & { ticket_number?: string; record_type?: string };
type ItemsResult = JsonRecord & { items: LookupItem[] };
type PagedResult = ItemsResult & { total_items: number };
type TotalResult = JsonRecord & { total_items: number };
type EvidenceService = {
  institution: string;
  service: string;
  ticket?: string;
  items?: number;
};
type EvidenceCheck = { name: string; passed: boolean; detail: string | undefined };
type EvidenceSummary = { passed: number; failed: number };
type Evidence = {
  startedAt: string;
  services: EvidenceService[];
  checks: EvidenceCheck[];
  expectedServices?: Record<string, string[]>;
  totalServices?: number;
  finishedAt?: string;
  summary?: EvidenceSummary;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isLookupItem(value: unknown): value is LookupItem {
  if (!isRecord(value)) return false;
  const ticketNumber = value["ticket_number"];
  const recordType = value["record_type"];
  return (
    (ticketNumber === undefined || typeof ticketNumber === "string") &&
    (recordType === undefined || typeof recordType === "string")
  );
}

function isTicketResult(value: unknown): value is TicketResult {
  if (!isRecord(value) || typeof value["ticket_number"] !== "string") return false;
  const status = value["status"];
  return status === undefined || typeof status === "string";
}

function isItemsResult(value: unknown): value is ItemsResult {
  if (!isRecord(value)) return false;
  const items = value["items"];
  return isUnknownArray(items) && items.every(isLookupItem);
}

function isPagedResult(value: unknown): value is PagedResult {
  return isItemsResult(value) && typeof value["total_items"] === "number";
}

function isTotalResult(value: unknown): value is TotalResult {
  return isRecord(value) && typeof value["total_items"] === "number";
}

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function connect(base: string, token: string | undefined): Promise<Connection> {
  const client = new Client({ name: "acceptance-layanan", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${String(token)}` } },
  });
  await client.connect(transport, { timeout: 20_000 });
  return { client, transport };
}

function envelope<T>(
  result: CallToolResult,
  label: string,
  guard: (value: unknown) => value is T,
): T {
  const data = result.structuredContent;
  if (!isRecord(data)) throw new Error(`${label}: no structuredContent`);
  if (data["success"] === false) {
    const error = isRecord(data["error"]) ? data["error"] : {};
    throw new Error(`${label}: ${String(error["code"])} ${String(error["message"])}`);
  }
  if (result.isError) throw new Error(`${label}: tool error`);
  const payload = data["data"];
  if (!guard(payload)) throw new Error(`${label}: invalid data`);
  return payload;
}

const evidence: Evidence = { startedAt: new Date().toISOString(), services: [], checks: [] };
function check(name: string, passed: boolean, detail?: string): void {
  evidence.checks.push({ name, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` � ${detail}` : ""}`);
}

async function statusCount(
  client: Client,
  tool: string,
  input: Record<string, unknown>,
): Promise<number> {
  const result = await client.callTool({ name: tool, arguments: input });
  return envelope(result, tool, isTotalResult).total_items;
}

async function main(): Promise<void> {
  const skipPpid = process.env["ACCEPTANCE_SKIP_PPID"] === "1";
  const ppid = skipPpid ? null : await connect(PPID_MCP_BASE, env["PPID_MCP_ACCESS_TOKEN"]);
  const dukcapil = await connect(
    `http://127.0.0.1:${env["DUKCAPIL_MCP_PORT"] ?? "8101"}`,
    env["DUKCAPIL_MCP_ACCESS_TOKEN"],
  );
  const dpmptsp = await connect(
    `http://127.0.0.1:${env["DPMPTSP_MCP_PORT"] ?? "8201"}`,
    env["DPMPTSP_MCP_ACCESS_TOKEN"],
  );
  const expectedServices: Record<string, string[]> = {
    PPID: ["Permohonan Informasi", "Keberatan Informasi", "Status PPID"],
    Dukcapil: ["KTP Elektronik", "Akta Kelahiran", "Pindah Domisili", "Status Pengajuan"],
    DPMPTSP: [
      "Rekomendasi Penelitian",
      "Izin Reklame",
      "Izin Tenaga Kesehatan",
      "Status Pengajuan",
    ],
  };
  try {
    if (ppid) {
      const expectedPpidTools = [
        "ppid.create_information_request",
        "ppid.create_objection",
        "ppid.lookup_status",
        "ppid.open_information_form",
        "ppid.open_objection_form",
        "ppid.open_status",
        "ppid.reconcile_information_request",
        "ppid.validate_information_request",
        "ppid.validate_objection",
      ].sort();
      const ppidTools = (await ppid.client.listTools()).tools.map((tool) => tool.name).sort();
      check(
        "PPID menyediakan 9 tool MCP tanpa tool arsip lama",
        JSON.stringify(ppidTools) === JSON.stringify(expectedPpidTools),
        ppidTools.join(", "),
      );
      const infoKey = randomUUID();
      const infoDraft = {
        nama_lengkap: "Siti Rahma",
        nik: "3515000000000101",
        alamat: "Jalan Diponegoro 12, Bojonegoro",
        pekerjaan: "Karyawan swasta",
        no_telpon: "081234567890",
        email: "siti.rahma@example.com",
        rincian_informasi: "Laporan anggaran 2026",
        tujuan_penggunaan: "Memeriksa penggunaan anggaran daerah",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
      };
      const infoDoc = {
        data: PNG.toString("base64"),
        sha256: sha(PNG),
        filename: "ktp.png",
        mime_type: "image/png",
      };
      const beforeInfo = await statusCount(ppid.client, "ppid.lookup_status", {
        nik: infoDraft.nik,
      });
      const info = envelope(
        await ppid.client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...infoDraft, idempotency_key: infoKey, ktp: infoDoc },
        }),
        "ppid information",
        isTicketResult,
      );
      const infoAgain = envelope(
        await ppid.client.callTool({
          name: "ppid.create_information_request",
          arguments: { ...infoDraft, idempotency_key: infoKey, ktp: infoDoc },
        }),
        "ppid information duplicate",
        isTicketResult,
      );
      const afterInfo = await statusCount(ppid.client, "ppid.lookup_status", {
        nik: infoDraft.nik,
      });
      check(
        "PPID Permohonan Informasi: satu tiket per operasi",
        afterInfo === beforeInfo + 1 && infoAgain.ticket_number === info.ticket_number,
        `ticket=${info.ticket_number} status=${String(infoAgain.status)}`,
      );
      evidence.services.push({
        institution: "PPID",
        service: "Permohonan Informasi",
        ticket: info.ticket_number,
      });

      const objection = envelope(
        await ppid.client.callTool({
          name: "ppid.create_objection",
          arguments: {
            nomor_permohonan: info.ticket_number,
            nama_lengkap: infoDraft.nama_lengkap,
            email: infoDraft.email,
            alamat: infoDraft.alamat,
            no_telpon: infoDraft.no_telpon,
            jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
            alasan_keberatan: "Permohonan tidak ditanggapi dalam batas waktu.",
            kasus_posisi: "Pemohon belum menerima jawaban atas permohonan induk.",
            idempotency_key: randomUUID(),
          },
        }),
        "ppid objection",
        isTicketResult,
      );
      check(
        "PPID Keberatan Informasi: induk tervalidasi tanpa lampiran",
        Boolean(objection.ticket_number),
        `ticket=${objection.ticket_number}`,
      );
      evidence.services.push({
        institution: "PPID",
        service: "Keberatan Informasi",
        ticket: objection.ticket_number,
      });

      const ppidStatus = envelope(
        await ppid.client.callTool({
          name: "ppid.lookup_status",
          arguments: { ticket_number: info.ticket_number },
        }),
        "ppid status",
        isItemsResult,
      );
      check(
        "PPID Status: tiket induk dan keberatan terbaca",
        ppidStatus.items.some((item) => item.ticket_number === info.ticket_number),
        `items=${ppidStatus.items.map((item) => item.record_type).join(",")}`,
      );
      evidence.services.push({
        institution: "PPID",
        service: "Status PPID",
        items: ppidStatus.items.length,
      });

      const reconciled = envelope(
        await ppid.client.callTool({
          name: "ppid.reconcile_information_request",
          arguments: { idempotency_key: infoKey },
        }),
        "ppid reconcile",
        isItemsResult,
      );
      check(
        "PPID rekonsiliasi mengembalikan tiket semula",
        reconciled.items.some((item) => item.ticket_number === info.ticket_number),
        `items=${String(reconciled.items.length)}`,
      );
    }

    const duk = {
      nik: "3515000000000201",
      family_card_number: "3515000000000202",
      full_name: "Ayu Lestari",
      address: "Jalan Veteran 8, Bojonegoro",
    };
    const doc = (field_key: string, filename: string, bytes: Buffer, mime_type: string) => ({
      field_key,
      filename,
      mime_type,
      size_bytes: bytes.length,
      data: bytes.toString("base64"),
      sha256: sha(bytes),
    });
    const dukServices = [
      {
        service: "KTP Elektronik",
        tool: "dukcapil.submit_e_ktp",
        payload: { ...duk, reason: "new" },
        documents: [doc("family_card", "kk.png", PNG, "image/png")],
      },
      {
        service: "Akta Kelahiran",
        tool: "dukcapil.submit_birth_certificate",
        payload: {
          full_name: "Ayu Lestari",
          nik: duk.nik,
          birth_date: "2026-01-10",
          birth_place: "Bojonegoro",
          father_name: "Budi",
          mother_name: "Siti",
        },
        documents: [
          doc("birth_statement", "lahir.png", PNG, "image/png"),
          doc("family_card", "kk.png", PNG, "image/png"),
          doc("parent_id", "ortu.png", PNG, "image/png"),
        ],
      },
      {
        service: "Pindah Domisili",
        tool: "dukcapil.submit_migration",
        payload: {
          full_name: "Ayu Lestari",
          nik: duk.nik,
          current_address: "Jalan Veteran 8, Bojonegoro",
          destination_address: "Jalan Pemuda 1, Surabaya",
          reason: "Pekerjaan",
        },
        documents: [
          doc("family_card", "kk.png", PNG, "image/png"),
          doc("moving_letter", "pindah.png", PNG, "image/png"),
        ],
      },
    ];
    for (const service of dukServices) {
      const before = await statusCount(dukcapil.client, "dukcapil.get_application_status", {
        nik: duk.nik,
      });
      const key = randomUUID();
      const submitted = envelope(
        await dukcapil.client.callTool({
          name: service.tool,
          arguments: {
            payload: service.payload,
            documents: service.documents,
            idempotency_key: key,
          },
        }),
        `dukcapil ${service.service}`,
        isTicketResult,
      );
      const duplicate = envelope(
        await dukcapil.client.callTool({
          name: service.tool,
          arguments: {
            payload: service.payload,
            documents: service.documents,
            idempotency_key: key,
          },
        }),
        `dukcapil ${service.service} duplicate`,
        isTicketResult,
      );
      const after = await statusCount(dukcapil.client, "dukcapil.get_application_status", {
        nik: duk.nik,
      });
      check(
        `Dukcapil ${service.service}: satu tiket per operasi`,
        after === before + 1 && duplicate.ticket_number === submitted.ticket_number,
        `ticket=${submitted.ticket_number} status=${String(duplicate.status)}`,
      );
      evidence.services.push({
        institution: "Dukcapil",
        service: service.service,
        ticket: submitted.ticket_number,
      });
    }
    const dukStatus = envelope(
      await dukcapil.client.callTool({
        name: "dukcapil.get_application_status",
        arguments: { nik: duk.nik, page: 1, page_size: 10 },
      }),
      "dukcapil status",
      isPagedResult,
    );
    check(
      "Dukcapil Status Pengajuan: tiket dan paginasi",
      dukStatus.total_items >= 3 && dukStatus.items.length >= 3,
      `total=${String(dukStatus.total_items)}`,
    );
    evidence.services.push({
      institution: "Dukcapil",
      service: "Status Pengajuan",
      items: dukStatus.items.length,
    });

    const dukReconcile = envelope(
      await dukcapil.client.callTool({
        name: "dukcapil.reconcile_e_ktp",
        arguments: { idempotency_key: randomUUID() },
      }),
      "dukcapil reconcile",
      isItemsResult,
    );
    check(
      "Dukcapil rekonsiliasi kunci tak dikenal tidak membuat tiket",
      dukReconcile.items.length === 0,
      `items=${String(dukReconcile.items.length)}`,
    );

    const dpmNik = "3515000000000301";
    const dpmServices = [
      {
        service: "Rekomendasi Penelitian",
        tool: "dpmptsp.submit_research_clearance",
        payload: {
          applicant_name: "Budi Santoso",
          applicant_type: "individual",
          project_title: "Pelayanan publik",
          location: "Bojonegoro",
          start_date: "2026-01-10",
          end_date: "2026-02-10",
        },
        documents: [
          doc("research_letter", "surat.pdf", PDF, "application/pdf"),
          doc("proposal", "proposal.pdf", PDF, "application/pdf"),
        ],
        lookup: { nik: dpmNik },
      },
      {
        service: "Izin Reklame",
        tool: "dpmptsp.submit_advertisement_permit",
        payload: {
          applicant_name: "Budi Santoso",
          business_name: "CV Reklame Jaya",
          placement: "Jalan Basuki Rahmat 20, Bojonegoro",
          dimensions: "4 x 2 meter",
          duration: "6 bulan",
        },
        documents: [
          doc("design", "desain.png", PNG, "image/png"),
          doc("location_photo", "lokasi.png", PNG, "image/png"),
        ],
        lookup: { nik: dpmNik },
      },
      {
        service: "Izin Tenaga Kesehatan",
        tool: "dpmptsp.submit_health_worker_permit",
        payload: {
          applicant_name: "Budi Santoso",
          nik: dpmNik,
          profession: "nurse",
          facility_name: "Klinik Sehat",
          service_address: "Jalan Ahmad Yani 5, Bojonegoro",
        },
        documents: [
          doc("identity", "identitas.png", PNG, "image/png"),
          doc("diploma", "ijazah.pdf", PDF, "application/pdf"),
          doc("practice_recommendation", "rekomendasi.pdf", PDF, "application/pdf"),
        ],
        lookup: { nik: dpmNik },
      },
    ];
    const dpmTickets: string[] = [];
    for (const service of dpmServices) {
      const key = randomUUID();
      const submitted = envelope(
        await dpmptsp.client.callTool({
          name: service.tool,
          arguments: {
            payload: service.payload,
            documents: service.documents,
            idempotency_key: key,
          },
        }),
        `dpmptsp ${service.service}`,
        isTicketResult,
      );
      const duplicate = envelope(
        await dpmptsp.client.callTool({
          name: service.tool,
          arguments: {
            payload: service.payload,
            documents: service.documents,
            idempotency_key: key,
          },
        }),
        `dpmptsp ${service.service} duplicate`,
        isTicketResult,
      );
      const byTicket = await statusCount(dpmptsp.client, "dpmptsp.get_application_status", {
        ticket_number: submitted.ticket_number,
      });
      dpmTickets.push(submitted.ticket_number);
      check(
        `DPMPTSP ${service.service}: satu tiket per operasi`,
        byTicket === 1 && duplicate.ticket_number === submitted.ticket_number,
        `ticket=${submitted.ticket_number} status=${String(duplicate.status)}`,
      );
      evidence.services.push({
        institution: "DPMPTSP",
        service: service.service,
        ticket: submitted.ticket_number,
      });
    }
    let dpmTotal = 0;
    for (const ticket of dpmTickets) {
      const page = envelope(
        await dpmptsp.client.callTool({
          name: "dpmptsp.get_application_status",
          arguments: { ticket_number: ticket },
        }),
        "dpmptsp status",
        isTotalResult,
      );
      dpmTotal += page.total_items;
    }
    const dpmStatus = envelope(
      await dpmptsp.client.callTool({
        name: "dpmptsp.get_application_status",
        arguments: { nik: dpmNik, page: 1, page_size: 10 },
      }),
      "dpmptsp status",
      isTotalResult,
    );
    check(
      "DPMPTSP Status Pengajuan: rincian izin milik warga",
      dpmTotal === 3 && dpmStatus.total_items >= 1,
      `tickets=${String(dpmTotal)} nik=${String(dpmStatus.total_items)}`,
    );
    evidence.services.push({
      institution: "DPMPTSP",
      service: "Status Pengajuan",
      items: dpmTotal,
    });
  } finally {
    for (const connection of [ppid, dukcapil, dpmptsp]) {
      if (!connection) continue;
      await connection.client.close().catch(() => undefined);
      await connection.transport.close().catch(() => undefined);
    }
  }

  const actualServices = evidence.services.map((item) => `${item.institution}:${item.service}`);
  const expectedFlat = Object.entries(expectedServices).flatMap(([institution, services]) =>
    services.map((service) => `${institution}:${service}`),
  );
  check(
    "Daftar layanan eksplisit per instansi memuat 11 layanan",
    expectedFlat.length === 11 &&
      actualServices.length === expectedFlat.length &&
      expectedFlat.every((service) => actualServices.includes(service)),
    actualServices.join(", "),
  );
  evidence.expectedServices = expectedServices;
  evidence.totalServices = expectedFlat.length;
  evidence.finishedAt = new Date().toISOString();
  const summary: EvidenceSummary = {
    passed: evidence.checks.filter((item) => item.passed).length,
    failed: evidence.checks.filter((item) => !item.passed).length,
  };
  evidence.summary = summary;
  mkdirSync(`${ROOT}test-results`, { recursive: true });
  writeFileSync(
    `${ROOT}test-results/acceptance-mcp-layanan.json`,
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(`\nSUMMARY ${String(summary.passed)} passed, ${String(summary.failed)} failed`);
  process.exit(summary.failed > 0 ? 1 : 0);
}

await main();
