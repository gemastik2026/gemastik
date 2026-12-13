/**
 * Browser acceptance for PPID response/resolution timing.
 *
 * Seeds information requests and objections through the real PPID MCP server,
 * completes one pair through the admin API, starts another pair through the
 * admin UI on desktop, then checks the admin dashboard/detail layouts and the
 * Status PPID MCP App on desktop and narrow/mobile viewports.
 *
 * Usage (stack running):
 *   node scripts/acceptance-browser-timing-ppid.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  API_BASE,
  APP_ORIGIN,
  PLATFORM_DB,
  PPID_API_BASE,
  PPID_MCP_BASE,
  env,
} from "./lib/acceptance-env.mjs";

const ROOT = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const EVIDENCE = `${ROOT}docs/evidence/ppid-timing-2026-12-13`;
const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ??
  "file:///C:/Users/faishal/AppData/Local/Microsoft/WinGet/Packages/OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe/node-v24.20.0-win-x64/node_modules/@playwright/cli/node_modules/playwright/index.mjs";
const { chromium } = await import(PLAYWRIGHT);

const PPID_WEB = process.env.PPID_WEB_BASE ?? "http://localhost:5173";
const ADMIN_ORIGIN = "http://localhost:5173";
const checks = [];
const artifacts = { startedAt: new Date().toISOString() };

function record(name, ok, detail = null) {
  checks.push({ name, ok, detail, at: new Date().toISOString() });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${JSON.stringify(detail)}` : ""}`);
  if (!ok) throw new Error(`TIMING_BROWSER_CHECK_FAILED: ${name}`);
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function withMcp(callback) {
  const client = new Client({ name: "timing-acceptance", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${PPID_MCP_BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${env.PPID_MCP_ACCESS_TOKEN}` } },
  });
  await client.connect(transport);
  try {
    return await callback(client);
  } finally {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

function ticketFrom(result) {
  const ticket = result.structuredContent?.data?.ticket_number;
  if (!ticket) throw new Error(`MCP ticket missing: ${JSON.stringify(result.structuredContent)}`);
  return ticket;
}

const applicant = {
  nama_lengkap: "Rina Uji Waktu",
  nik: "3515000000000222",
  alamat: "Jalan Diponegoro 22, Bojonegoro",
  pekerjaan: "Karyawan swasta",
  no_telpon: "081234567890",
  email: "rina.waktu@example.com",
};

async function seedRequest(client, suffix) {
  const result = await client.callTool({
    name: "ppid.create_information_request",
    arguments: {
      ...applicant,
      email: `rina.waktu.${suffix}@example.com`,
      rincian_informasi: `Laporan anggaran 2026 untuk pemeriksaan publik (${suffix})`,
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
    },
  });
  return ticketFrom(result);
}

async function seedObjection(client, parentTicket, suffix) {
  const result = await client.callTool({
    name: "ppid.create_objection",
    arguments: {
      nomor_permohonan: parentTicket,
      nama_lengkap: applicant.nama_lengkap,
      email: `rina.waktu.${suffix}@example.com`,
      alamat: applicant.alamat,
      no_telpon: applicant.no_telpon,
      jenis_keberatan: "Tidak ditanggapinya permintaan informasi",
      alasan_keberatan: "Permohonan belum memperoleh tanggapan yang diperlukan.",
      kasus_posisi: "Permohonan telah diajukan dan batas waktu layanan telah berlalu.",
      idempotency_key: randomUUID(),
    },
  });
  return ticketFrom(result);
}

async function adminLogin() {
  const response = await fetch(`${PPID_API_BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ADMIN_ORIGIN },
    body: JSON.stringify({
      username: env.FIRST_ADMIN_USERNAME,
      password: env.FIRST_ADMIN_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error(`admin login ${response.status}`);
  const setCookie = (response.headers.getSetCookie?.() ?? [])
    .map((entry) => entry.split(";")[0])
    .find((entry) => entry.startsWith("access_token="));
  if (!setCookie) throw new Error("admin cookie missing");
  return setCookie;
}

function adminClient(cookie) {
  return async (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Origin", ADMIN_ORIGIN);
    headers.set("Cookie", cookie);
    if (init.body && !(init.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }
    const response = await fetch(`${PPID_API_BASE}${path}`, { ...init, headers });
    if (!response.ok) {
      throw new Error(
        `${init.method ?? "GET"} ${path} -> ${response.status} ${await response.text()}`,
      );
    }
    return response.status === 204 ? null : response.json();
  };
}

async function findIds(admin, requestTicket, objectionTicket) {
  const requestList = await admin(
    `/api/admin/permohonan?status=all&search=${encodeURIComponent(requestTicket)}&page=1&page_size=10`,
  );
  const objectionList = await admin(
    `/api/admin/keberatan?status=all&search=${encodeURIComponent(objectionTicket)}&page=1&page_size=10`,
  );
  const request = requestList.items.find((item) => item.ticket_number === requestTicket);
  const objection = objectionList.items.find((item) => item.ticket_number === objectionTicket);
  if (!request || !objection) throw new Error("seeded tickets missing from admin lists");
  return { requestId: request.id, objectionId: objection.id };
}

async function activateStatusSkill(conversationId, db) {
  const connection = (
    await db.query(
      `select id from public.mcp_connections where endpoint ilike '%ppid-mcp-server%' limit 1`,
    )
  ).rows[0];
  const skill = (
    await db.query(
      `select id, revision, digest, name from public.mcp_skills
        where connection_id = $1 and uri = 'skill://ppid/status-ppid/SKILL.md' and is_active
        order by revision desc limit 1`,
      [connection.id],
    )
  ).rows[0];
  if (!skill) throw new Error("status skill missing; run seed:mcp-connections first");
  await db.query(
    `insert into public.agent_service_sessions (
       conversation_id, active_skill_id, active_revision_id, active_connection_id,
       active_skill_name, active_institution_name, active_skill_revision,
       active_digest, activation_version
     ) values ($1, $2, $2, $3, $4, 'PPID', $5, $6, 1)
     on conflict (conversation_id) do update set
       active_skill_id = excluded.active_skill_id,
       active_revision_id = excluded.active_revision_id,
       active_connection_id = excluded.active_connection_id,
       active_skill_name = excluded.active_skill_name,
       active_institution_name = excluded.active_institution_name,
       active_skill_revision = excluded.active_skill_revision,
       active_digest = excluded.active_digest,
       activation_version = 1,
       updated_at = now()`,
    [conversationId, skill.id, connection.id, skill.name, skill.revision, skill.digest],
  );
}

async function createConversation() {
  const created = await fetch(`${API_BASE}/gov-agent/conversations`, {
    method: "POST",
    headers: { Origin: APP_ORIGIN },
  });
  if (!created.ok) throw new Error(`conversation ${created.status}`);
  const conversation = await created.json();
  const setCookie = (created.headers.getSetCookie?.() ?? [])
    .map((entry) => entry.split(";")[0])
    .find((entry) => entry.startsWith("gov-agent=") || entry.startsWith("__Host-gov-agent="));
  if (!setCookie) throw new Error("citizen cookie missing");
  return {
    conversation,
    cookie: {
      name: setCookie.slice(0, setCookie.indexOf("=")),
      value: setCookie.slice(setCookie.indexOf("=") + 1),
    },
  };
}

async function loginAdminUi(page) {
  await page.goto(`${PPID_WEB}/admin/login`, { waitUntil: "networkidle", timeout: 60_000 });
  await page.getByLabel("Username").fill(env.FIRST_ADMIN_USERNAME);
  await page.getByLabel("Password", { exact: true }).fill(env.FIRST_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 60_000 });
  await page.getByRole("heading", { name: "Dashboard PPID", level: 1, exact: true }).waitFor({
    timeout: 60_000,
  });
}

async function assertPerformance(page, label) {
  const section = page.locator('[data-slot="card"]').filter({ hasText: "Kinerja Pelayanan" });
  await section.first().waitFor({ timeout: 60_000 });
  await section
    .first()
    .getByText(/· \d+ tiket/)
    .first()
    .waitFor({ timeout: 60_000 });
  const text = await section.first().innerText();
  record(`${label}: bagian Kinerja Pelayanan tampil`, text.includes("Kinerja Pelayanan"), {
    excerpt: text.slice(0, 240),
  });
  record(
    `${label}: keterangan dasar perhitungan tampil`,
    text.includes("Berdasarkan tanggal respons pertama atau penyelesaian"),
  );
  record(
    `${label}: filter 7/30/90 hari tersedia dan default 30`,
    (await section
      .getByRole("button", { name: "30 hari terakhir" })
      .getAttribute("aria-pressed")) === "true",
  );
  record(
    `${label}: rata-rata kedua layanan menampilkan sampel`,
    /· \d+ tiket/.test(text) && !text.includes("Belum ada data"),
    { excerpt: text.slice(0, 400) },
  );
}

async function assertDashboardQueue(page, label) {
  record(
    `${label}: tautan Menunggu dan Sedang Diproses tersedia`,
    (await page.getByRole("link", { name: /Permohonan menunggu/i }).count()) === 1 &&
      (await page.getByRole("link", { name: /Permohonan sedang diproses/i }).count()) === 1 &&
      (await page.getByRole("link", { name: /Keberatan menunggu/i }).count()) === 1 &&
      (await page.getByRole("link", { name: /Keberatan sedang diproses/i }).count()) === 1,
  );
}

async function startThroughAdminUi(page, kind, id, label) {
  const path = kind === "request" ? "permohonan" : "keberatan";
  await page.goto(`${PPID_WEB}/admin/${path}/${id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Mulai Proses" }).waitFor({ timeout: 60_000 });
  record(`${label}: tombol Mulai Proses tampil pada tiket Menunggu`, true);
  await page.getByRole("button", { name: "Mulai Proses" }).click();
  await page.getByText("Sedang Diproses", { exact: true }).first().waitFor({ timeout: 60_000 });
  record(`${label}: status berubah menjadi Sedang Diproses setelah server menyimpan`, true);
  record(
    `${label}: tombol Mulai Proses hilang dan tindakan akhir tersedia`,
    (await page.getByRole("button", { name: "Mulai Proses" }).count()) === 0 &&
      (kind === "request"
        ? (await page.getByRole("button", { name: "Setujui" }).count()) === 1
        : (await page.getByRole("button", { name: "Berikan Tanggapan" }).count()) === 1),
  );
  const firstResponse = await page
    .locator("dt")
    .filter({ hasText: "Waktu respons pertama" })
    .first()
    .locator("xpath=following-sibling::dd")
    .innerText();
  const resolution = await page
    .locator("dt")
    .filter({ hasText: "Waktu penyelesaian" })
    .first()
    .locator("xpath=following-sibling::dd")
    .innerText();
  record(
    `${label}: kedua durasi dirender setelah mulai proses`,
    firstResponse.length > 0 &&
      !firstResponse.includes("Tidak tercatat") &&
      firstResponse !== "Menunggu" &&
      resolution.startsWith("Berjalan "),
    { firstResponse, resolution },
  );
}

async function assertCompletedDetail(page, kind, id, label) {
  const path = kind === "request" ? "permohonan" : "keberatan";
  await page.goto(`${PPID_WEB}/admin/${path}/${id}`, { waitUntil: "networkidle" });
  await page.getByText(kind === "request" ? "Hasil Pemrosesan" : "Tanggapan Atasan PPID").waitFor({
    timeout: 60_000,
  });
  const body = (await page.locator("body").innerText()).toLowerCase();
  const hasBothDurations =
    body.includes("waktu respons pertama") &&
    body.includes("waktu penyelesaian") &&
    !body.includes("tidak tercatat");
  if (!hasBothDurations) {
    console.error("COMPLETED_DETAIL_BODY", body);
  }
  record(`${label}: detail selesai menampilkan kedua durasi`, hasBothDurations);
}

async function searchStatusApp(frame, ticket) {
  await frame.locator("#status-query").waitFor({ timeout: 20_000 });
  await frame.locator("#status-query").fill(ticket);
  await frame.getByRole("button", { name: "Cari" }).click({ timeout: 30_000 });
  const card = frame.locator(".card").filter({ hasText: ticket }).first();
  await card.waitFor({ timeout: 30_000 });
  return await frame.locator(".items").innerText();
}

async function openStatusApp(page, label, ticket) {
  await page.goto(APP_ORIGIN, { waitUntil: "networkidle", timeout: 60_000 });
  await page.waitForTimeout(1_500);
  await page
    .getByRole("button", { name: /buka percakapan gov-agent/i })
    .first()
    .click();
  await page.getByRole("dialog", { name: /gov-agent/i }).waitFor({ timeout: 30_000 });
  const composer = page.getByLabel("Ketik pertanyaan Anda");
  await composer.fill(`cek status tiket ${ticket}`);
  await page.getByLabel("Kirim pesan").click();
  const isMobile = ((await page.viewportSize())?.width ?? 1280) <= 900;
  const tab = page.getByRole("tab", { name: "Status" });
  if (isMobile) {
    await tab.waitFor({ timeout: 240_000 });
    await tab.click();
  }
  const frame = page.frameLocator("iframe.mcp-app__frame");
  try {
    await frame.locator("#status-query").waitFor({ timeout: 240_000 });
  } catch (error) {
    await page.screenshot({
      path: `${EVIDENCE}/status-open-${label.replaceAll(" ", "-")}-failed.png`,
      fullPage: true,
    });
    console.error(
      "STATUS_DIALOG_TEXT",
      (await page.getByRole("dialog", { name: /gov-agent/i }).innerText()).slice(0, 2000),
    );
    throw error;
  }
  record(`${label}: aplikasi Status PPID terbuka`, true);
  return frame;
}

const db = new pg.Client({
  connectionString: `postgres://${PLATFORM_DB.user}:${PLATFORM_DB.password}@${PLATFORM_DB.host}:${PLATFORM_DB.port}/${PLATFORM_DB.database}`,
});
await db.connect();

try {
  mkdirSync(EVIDENCE, { recursive: true });
  const seeded = await withMcp(async (client) => {
    const completedParent = await seedRequest(client, "completed");
    const completedObjection = await seedObjection(client, completedParent, "completed");
    const activeParent = await seedRequest(client, "active");
    const activeObjection = await seedObjection(client, activeParent, "active");
    return { completedParent, completedObjection, activeParent, activeObjection };
  });
  artifacts.tickets = seeded;

  const adminCookie = await adminLogin();
  const admin = adminClient(adminCookie);
  const completedIds = await findIds(admin, seeded.completedParent, seeded.completedObjection);
  const activeIds = await findIds(admin, seeded.activeParent, seeded.activeObjection);

  await admin(`/api/admin/permohonan/${completedIds.requestId}/start`, { method: "POST" });
  const completedForm = new FormData();
  completedForm.set("admin_response", "Dokumen anggaran telah disiapkan untuk pemohon.");
  await admin(`/api/admin/permohonan/${completedIds.requestId}/approve`, {
    method: "POST",
    body: completedForm,
  });
  await admin(`/api/admin/keberatan/${completedIds.objectionId}/start`, { method: "POST" });
  await admin(`/api/admin/keberatan/${completedIds.objectionId}/respond`, {
    method: "POST",
    body: JSON.stringify({ admin_response: "Keberatan telah ditelaah oleh Atasan PPID." }),
  });

  const completionSummary = await admin("/api/admin/dashboard/summary");
  record(
    "API ringkasan membedakan Menunggu dan Sedang Diproses",
    completionSummary.pending >= 1 &&
      completionSummary.approved >= 1 &&
      completionSummary.objections_responded >= 1,
    completionSummary,
  );
  const performance = await admin("/api/admin/dashboard/performance?days=30");
  record(
    "API kinerja mengembalikan sampel respons dan penyelesaian untuk kedua layanan",
    performance.requests.first_response.count >= 1 &&
      performance.requests.resolution.count >= 1 &&
      performance.objections.first_response.count >= 1 &&
      performance.objections.resolution.count >= 1,
    {
      requests: performance.requests,
      objections: performance.objections,
      period: performance.period,
    },
  );

  const browser = await chromium.launch({ headless: true });
  try {
    // Desktop admin journey: dashboard, start both active tickets, completed detail.
    const desktop = await browser.newContext({
      viewport: { width: 1280, height: 950 },
      locale: "id-ID",
    });
    const desktopPage = await desktop.newPage();
    try {
      await loginAdminUi(desktopPage);
      await assertPerformance(desktopPage, "desktop admin");
      await assertDashboardQueue(desktopPage, "desktop admin");
      await desktopPage.screenshot({
        path: `${EVIDENCE}/admin-dashboard-desktop.png`,
        fullPage: true,
      });

      await startThroughAdminUi(
        desktopPage,
        "request",
        activeIds.requestId,
        "desktop admin permohonan",
      );
      await desktopPage.screenshot({
        path: `${EVIDENCE}/admin-detail-permohonan-desktop.png`,
        fullPage: true,
      });
      await startThroughAdminUi(
        desktopPage,
        "objection",
        activeIds.objectionId,
        "desktop admin keberatan",
      );
      await desktopPage.screenshot({
        path: `${EVIDENCE}/admin-detail-keberatan-desktop.png`,
        fullPage: true,
      });
      await assertCompletedDetail(desktopPage, "request", completedIds.requestId, "desktop admin");
      await assertCompletedDetail(
        desktopPage,
        "objection",
        completedIds.objectionId,
        "desktop admin",
      );
    } finally {
      await desktop.close();
    }

    // Mobile admin layout: dashboard, in-progress request, in-progress objection.
    const mobile = await browser.newContext({
      viewport: { width: 430, height: 900 },
      locale: "id-ID",
      isMobile: true,
      hasTouch: true,
    });
    const mobilePage = await mobile.newPage();
    try {
      await loginAdminUi(mobilePage);
      await assertPerformance(mobilePage, "mobile admin");
      await assertDashboardQueue(mobilePage, "mobile admin");
      await mobilePage.screenshot({
        path: `${EVIDENCE}/admin-dashboard-mobile.png`,
        fullPage: true,
      });
      for (const [kind, id, label] of [
        ["request", activeIds.requestId, "mobile admin permohonan"],
        ["objection", activeIds.objectionId, "mobile admin keberatan"],
      ]) {
        const path = kind === "request" ? "permohonan" : "keberatan";
        await mobilePage.goto(`${PPID_WEB}/admin/${path}/${id}`, { waitUntil: "networkidle" });
        await mobilePage.getByText("Sedang Diproses", { exact: true }).first().waitFor({
          timeout: 60_000,
        });
        const text = (await mobilePage.locator("body").innerText()).toLowerCase();
        record(
          `${label}: layout ponsel menampilkan status dan kedua durasi`,
          text.includes("waktu respons pertama") &&
            text.includes("waktu penyelesaian") &&
            text.includes("berjalan "),
        );
        await mobilePage.screenshot({
          path: `${EVIDENCE}/admin-detail-${kind}-mobile.png`,
          fullPage: true,
        });
      }
    } finally {
      await mobile.close();
    }

    // Status PPID MCP App on desktop and narrow viewports.
    const { conversation, cookie } = await createConversation();
    await activateStatusSkill(conversation.conversationId, db);
    artifacts.conversationId = conversation.conversationId;

    for (const viewport of [
      { name: "desktop", width: 1280, height: 950 },
      { name: "mobile", width: 430, height: 900 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        locale: "id-ID",
        isMobile: viewport.width <= 900,
        hasTouch: viewport.width <= 900,
      });
      await context.addCookies([{ ...cookie, domain: "localhost", path: "/" }]);
      const page = await context.newPage();
      try {
        const frame = await openStatusApp(page, `status ${viewport.name}`, seeded.completedParent);

        const completedParentText = await searchStatusApp(frame, seeded.completedParent);
        record(
          `status ${viewport.name}: permohonan selesai menampilkan status, riwayat, dan durasi`,
          completedParentText.includes("Disetujui") &&
            completedParentText.includes("Mulai diproses") &&
            completedParentText.includes("Waktu respons pertama") &&
            completedParentText.includes("Waktu penyelesaian") &&
            completedParentText.includes("Dokumen anggaran telah disiapkan"),
          { excerpt: completedParentText.slice(0, 700) },
        );
        record(
          `status ${viewport.name}: identitas petugas tidak tampil pada permohonan`,
          !completedParentText.includes(env.FIRST_ADMIN_USERNAME) &&
            !completedParentText.includes("first_responded_by_user_id"),
        );
        await page.screenshot({
          path: `${EVIDENCE}/status-permohonan-selesai-${viewport.name}.png`,
          fullPage: true,
        });

        const completedObjectionText = await searchStatusApp(frame, seeded.completedObjection);
        record(
          `status ${viewport.name}: keberatan selesai menampilkan status, tiket induk, dan durasi`,
          completedObjectionText.includes("Ditanggapi") &&
            completedObjectionText.includes(seeded.completedParent) &&
            completedObjectionText.includes("Waktu respons pertama") &&
            completedObjectionText.includes("Waktu penyelesaian"),
          { excerpt: completedObjectionText.slice(0, 700) },
        );
        record(
          `status ${viewport.name}: identitas petugas tidak tampil pada keberatan`,
          !completedObjectionText.includes(env.FIRST_ADMIN_USERNAME),
        );
        await page.screenshot({
          path: `${EVIDENCE}/status-keberatan-selesai-${viewport.name}.png`,
          fullPage: true,
        });

        const activeText = await searchStatusApp(frame, seeded.activeParent);
        record(
          `status ${viewport.name}: tiket Sedang Diproses menampilkan waktu mulai dan durasi berjalan`,
          activeText.includes("Sedang Diproses") &&
            activeText.includes("Petugas PPID mulai memproses pengajuan Anda pada") &&
            activeText.includes("Waktu respons pertama") &&
            activeText.includes("Berjalan "),
          { excerpt: activeText.slice(0, 700) },
        );
        record(
          `status ${viewport.name}: identitas petugas tetap tersembunyi pada tiket aktif`,
          !activeText.includes(env.FIRST_ADMIN_USERNAME),
        );
        await page.screenshot({
          path: `${EVIDENCE}/status-sedang-diproses-${viewport.name}.png`,
          fullPage: true,
        });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  artifacts.checks = checks;
  artifacts.summary = `${checks.filter((check) => check.ok).length}/${checks.length}`;
  writeFileSync(`${EVIDENCE}/timing-acceptance.json`, `${JSON.stringify(artifacts, null, 2)}\n`);
  writeFileSync(
    `${EVIDENCE}/timing-acceptance.txt`,
    [
      "PPID response/resolution timing browser acceptance",
      `Tickets: ${JSON.stringify(seeded)}`,
      `Conversation: ${artifacts.conversationId ?? "-"}`,
      "",
      ...checks.map((check) => `[${check.ok ? "PASS" : "FAIL"}] ${check.name}`),
      "",
      `SUMMARY ${artifacts.summary}`,
    ].join("\n"),
  );
  console.log(`SUMMARY ${artifacts.summary}`);
} finally {
  await db.end();
}
