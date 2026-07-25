import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  login, platformE2EEnabled, withPlatformFixture,
  waitForSourceStatus, type PlatformFixture,
} from "./helpers/platform-fixture";

test.describe.configure({ mode: "serial" });
test.skip(!platformE2EEnabled(), "Requires explicit confirmed development Supabase and RUN_PLATFORM_E2E=true");

async function expectAccessible(page: Page) {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
}

async function createInstitutionAndInvite(page: Page, fixture: PlatformFixture, input: { name: string; slug: string; email: string }) {
  await page.goto("/platform");
  await page.getByRole("button", { name: "Buat instansi" }).click();
  await page.getByLabel("Nama instansi").fill(input.name);
  await page.getByLabel("Slug").fill(input.slug);
  await page.getByRole("button", { name: "Buat instansi", exact: true }).last().click();
  await expect(page.getByText("Instansi berhasil dibuat.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: input.name })).toBeVisible();
  const institution = await fixture.admin.from("institutions").select("id").eq("slug", input.slug).single();
  if (institution.error) throw institution.error;
  fixture.institutionIds.push(institution.data.id);
  await page.getByRole("link", { name: input.name }).click();
  await page.getByLabel("Email admin instansi").fill(input.email);
  await page.getByRole("button", { name: "Kirim undangan" }).click();
  await expect(page.getByText(input.email)).toBeVisible();
  const invitation = await fixture.admin.from("invitations").select("id,status").eq("institution_id", institution.data.id).eq("email", input.email).single();
  expect(invitation.error).toBeNull();
  expect(invitation.data?.status).toBe("pending");
  await fixture.bridgeInvitation(invitation.data!.id, input.email);
  return institution.data.id;
}

async function addSource(page: Page, input: { kind: "file" | "text" | "url"; title: string; value: string }) {
  await page.getByRole("tab", { name: input.kind === "file" ? "File" : input.kind === "text" ? "Teks" : "URL" }).click();
  await page.getByLabel("Judul sumber").fill(input.title);
  if (input.kind === "file") await page.getByLabel("File sumber").setInputFiles(input.value);
  else if (input.kind === "text") await page.getByLabel("Isi sumber").fill(input.value);
  else await page.getByLabel("URL sumber").fill(input.value);
  await page.getByRole("button", { name: "Tambahkan sumber" }).click();
  await waitForSourceStatus(page, input.title);
}

async function chooseOption(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function configureAgent(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/agent`);
  await expect(page).toHaveURL(/\/agent\/[0-9a-f-]{36}$/i);
  await expect(page.getByRole("button", { name: "Buat agent" })).toHaveCount(0);
  const agentId = page.url().split("/").at(-1)!;

  await page.getByLabel("Nama agent").fill("x");
  await page.getByRole("button", { name: "Simpan draft" }).click();
  await expect(page.getByLabel("Nama agent")).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Nama agent").fill(`Agent PPID ${fixture.tag}`);
  await page.getByLabel("Deskripsi").fill("Asisten layanan PPID berbasis sumber resmi.");
  await page.getByLabel("Instruksi agent").fill("Jawab hanya dari evidence resmi dan gunakan tool PPID yang dipetakan.");
  await page.getByLabel("Pesan fallback").fill("Informasi belum dapat diverifikasi dari sumber resmi.");
  await page.getByRole("tab", { name: "Keahlian" }).click();
  const skillNames = page.getByLabel("Nama keahlian");
  if (await skillNames.count() === 0) await page.getByRole("button", { name: "Tambah keahlian" }).click();
  await skillNames.first().fill("Layanan PPID");
  await page.getByLabel("Deskripsi keahlian").first().fill("Memeriksa dan membuat permohonan PPID test.");
  await page.getByLabel("Instruksi keahlian").first().fill("Validasi field sebelum memanggil tool.");
  await page.getByRole("button", { name: "Tambah field" }).click();
  await page.getByLabel("Kunci field").fill("reference");
  await page.getByLabel("Label field").fill("Nomor referensi");
  await page.getByRole("checkbox", { name: "Field wajib diisi" }).click();
  await page.getByLabel("Panjang minimum").fill("8");
  await page.getByRole("tab", { name: "Skenario" }).click();
  await page.getByRole("button", { name: "Tambah skenario" }).click();
  await page.getByLabel("Nama skenario").fill("Jawaban grounded PPID");
  await page.getByLabel("Input skenario").fill("Jelaskan persyaratan layanan PPID dari sumber resmi dan sertakan sitasi.");
  await page.getByRole("checkbox", { name: "Skenario wajib lulus" }).click();
  await page.getByRole("checkbox", { name: "Sitasi wajib ada" }).click();
  await page.getByRole("button", { name: "Simpan draft" }).click();

  const tenant = await fixture.browserClient(fixture.emails.tenantA);
  await expect.poll(async () => (await tenant.from("agents").select("lock_version").eq("id", agentId).single()).data?.lock_version).toBe(2);
  await expectAccessible(page);
  return agentId;
}

async function configureKnowledge(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/knowledge`);
  await addSource(page, { kind: "file", title: `Dokumen ${fixture.tag}`, value: fixture.files.txt });
  await page.goto(`${base}/knowledge`);
  await addSource(page, { kind: "text", title: `Teks ${fixture.tag}`, value: "Persyaratan resmi layanan PPID adalah identitas pemohon dan rincian informasi yang diminta." });
  await page.goto(`${base}/knowledge`);
  await addSource(page, { kind: "url", title: `URL ${fixture.tag}`, value: "https://example.com/" });
  await expectAccessible(page);
}

async function configureMcp(page: Page, fixture: PlatformFixture, base: string) {
  await page.goto(`${base}/mcp`);
  await page.getByRole("button", { name: "Tambah koneksi" }).click();
  await page.getByLabel("Nama koneksi").fill(`PPID Referensi ${fixture.tag}`);
  const adapterEndpoint = process.env.PPID_ADAPTER_URL ?? `http://127.0.0.1:${process.env.PPID_ADAPTER_PORT ?? "3100"}/mcp`;
  await page.getByLabel("Endpoint").fill(adapterEndpoint);
  await page.getByRole("switch", { name: "Mode adapter referensi loopback" }).click();
  await page.getByRole("button", { name: "Simpan koneksi" }).click();
  await expect(page.getByText("Koneksi MCP berhasil disimpan.")).toBeVisible();
  await page.goto(`${base}/mcp`);
  const row = page.getByRole("row").filter({ hasText: `PPID Referensi ${fixture.tag}` });
  await row.getByRole("link", { name: "Kelola" }).click();
  await page.getByRole("button", { name: "Jalankan discovery" }).click();
  await expect(page.getByText("get_test_application_status", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("create_test_application", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("validate_application_draft", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Sehat", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Uji get_test_application_status" }).click();
  await expect(page.getByText("Ditolak", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Jalankan pengujian" })).toBeDisabled();
  await page.getByRole("button", { name: "Close" }).click().catch(() => page.keyboard.press("Escape"));

  for (const tool of ["get_test_application_status", "validate_application_draft", "create_test_application"]) {
    await page.getByRole("checkbox", { name: `Petakan ${tool} ke Layanan PPID` }).click();
  }
  await page.getByRole("checkbox", { name: "Mutasi create_test_application untuk Layanan PPID" }).click();
  await expect(page.getByRole("checkbox", { name: "Wajib konfirmasi create_test_application untuk Layanan PPID" })).toBeChecked();
  await page.getByRole("button", { name: "Simpan pemetaan" }).click();
  await expectAccessible(page);

  await page.getByRole("button", { name: "Uji get_test_application_status" }).click();
  await page.getByLabel("Input JSON").fill('{"reference":"PPID-TEST-000000000000"}');
  await page.getByRole("button", { name: "Jalankan pengujian" }).click();
  await expect(page.getByText("Status: success")).toBeVisible();
  await expect(page.getByText(/not_found/)).toBeVisible();
  await page.keyboard.press("Escape");

  const mutation = {
    applicantName: "Rina Pratama",
    email: `rina-${fixture.tag}@example.test`,
    informationRequested: "Anggaran desa",
    purpose: "Pengawasan publik",
    idempotencyKey: fixture.tag,
  };
  async function runMutation(input: typeof mutation) {
    await page.getByRole("button", { name: "Uji create_test_application" }).click();
    await page.getByLabel("Input JSON").fill(JSON.stringify(input));
    await expect(page.getByRole("button", { name: "Jalankan pengujian" })).toBeDisabled();
    await page.getByRole("checkbox", { name: "Saya mengonfirmasi pemanggilan tool mutasi" }).click();
    await page.getByRole("button", { name: "Jalankan pengujian" }).click();
  }

  await runMutation(mutation);
  await expect(page.getByText("Status: success")).toBeVisible();
  const firstOutput = await page.getByRole("heading", { name: "Output tersanitasi" }).locator("xpath=following-sibling::pre[1]").textContent();
  expect(firstOutput).toContain('"duplicate": false');
  const reference = firstOutput?.match(/PPID-TEST-[A-Z0-9]+/)?.[0];
  expect(reference).toBeTruthy();
  await page.keyboard.press("Escape");
  await page.reload();

  await runMutation(mutation);
  await expect(page.getByText("Status: success")).toBeVisible();
  const replayOutput = await page.getByRole("heading", { name: "Output tersanitasi" }).locator("xpath=following-sibling::pre[1]").textContent();
  expect(replayOutput).toContain('"duplicate": true');
  expect(replayOutput).toContain(reference!);
  await page.keyboard.press("Escape");
  await page.reload();

  await runMutation({ ...mutation, purpose: "Tujuan berbeda dengan idempotency key yang sama" });
  await expect(page.getByText("Status: failure")).toBeVisible();
  await expect(page.getByText("MCP tool rejected the request")).toBeVisible();
  await page.keyboard.press("Escape");
}

async function mapKnowledgeAndRunSandbox(page: Page, fixture: PlatformFixture, base: string, agentId: string) {
  await page.goto(`${base}/agent/${agentId}`);
  await page.getByRole("tab", { name: "Pengetahuan & tool" }).click();
  for (const title of [`Dokumen ${fixture.tag}`, `Teks ${fixture.tag}`, `URL ${fixture.tag}`]) {
    await page.getByRole("checkbox", { name: title, exact: true }).click();
  }
  await page.getByRole("button", { name: "Simpan draft" }).click();
  await page.goto(`${base}/sandbox`);
  await chooseOption(page, "Skenario tersimpan", "Jawaban grounded PPID");
  await page.getByRole("button", { name: "Jalankan sandbox" }).click();
  await expect(page.getByRole("heading", { name: "Jawaban agent" })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("Sitasi", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Knowledge" }).click();
  await expect(page.getByText(/Persyaratan resmi layanan PPID/i)).toBeVisible();
  await page.getByRole("tab", { name: "Tools" }).click();
  await expect(page.getByText(/Tidak ada tool|called|pending|denied/i)).toBeVisible();
  await expectAccessible(page);
}

async function publishTwoVersionsAndRollback(page: Page, base: string, agentId: string) {
  await page.goto(`${base}/versions`);
  await expect(page.getByText(/Lulus/).first()).toBeVisible();
  await page.getByRole("button", { name: "Publikasikan draft" }).click();
  await page.getByRole("button", { name: "Konfirmasi publikasi" }).click();
  await expect(page.getByText("Versi 1", { exact: true })).toBeVisible();

  await page.goto(`${base}/agent/${agentId}`);
  await page.getByLabel("Deskripsi").fill("Asisten layanan PPID versi kedua dengan evidence resmi.");
  await page.getByRole("button", { name: "Simpan draft" }).click();
  await page.goto(`${base}/sandbox`);
  await chooseOption(page, "Skenario tersimpan", "Jawaban grounded PPID");
  await page.getByRole("button", { name: "Jalankan sandbox" }).click();
  await expect(page.getByRole("heading", { name: "Jawaban agent" })).toBeVisible({ timeout: 90_000 });
  await page.goto(`${base}/versions`);
  await page.getByRole("button", { name: "Publikasikan draft" }).click();
  await page.getByRole("button", { name: "Konfirmasi publikasi" }).click();
  await expect(page.getByText("Versi 2", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bandingkan versi" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Sebelum" })).toBeVisible();
  await page.getByRole("button", { name: "Aktifkan kembali versi 1" }).click();
  await page.getByRole("button", { name: "Konfirmasi rollback" }).click();
  const versionOneRow = page.getByRole("row").filter({ hasText: "Versi 1" });
  await expect(versionOneRow.getByText("Aktif")).toBeVisible();
  await expect(page.getByText("Versi 2", { exact: true })).toBeVisible();
  await expectAccessible(page);
}

async function completeJourney(page: Page, fixture: PlatformFixture) {
  await login(page, fixture.emails.platform);
  await expectAccessible(page);
  const institutionA = await createInstitutionAndInvite(page, fixture, { name: `Task16 Tenant A ${fixture.tag}`, slug: fixture.slugs.tenantA, email: fixture.emails.tenantA });
  await createInstitutionAndInvite(page, fixture, { name: `Task16 Tenant B ${fixture.tag}`, slug: fixture.slugs.tenantB, email: fixture.emails.tenantB });
  await page.context().clearCookies();
  await login(page, fixture.emails.tenantA);
  await expect(page).toHaveURL(new RegExp(`/workspace/${fixture.slugs.tenantA}$`));
  const base = `/workspace/${fixture.slugs.tenantA}`;
  const agentId = await configureAgent(page, fixture, base);
  await configureKnowledge(page, fixture, base);
  await configureMcp(page, fixture, base);
  await mapKnowledgeAndRunSandbox(page, fixture, base, agentId);
  await publishTwoVersionsAndRollback(page, base, agentId);

  await page.goto(`${base}/audit`);
  await page.getByLabel("Aksi").fill("agent.published");
  await page.getByRole("button", { name: "Terapkan filter" }).click();
  await expect(page.getByText("agent.published").first()).toBeVisible();
  await expectAccessible(page);

  await page.context().clearCookies();
  await login(page, fixture.emails.platform);
  await page.goto("/platform/health");
  await expect(page.getByRole("heading", { name: "Kesehatan platform" })).toBeVisible();
  await expect(page.getByText(/Supabase/).first()).toBeVisible();
  await expect(page.getByText(`Agent PPID ${fixture.tag}`)).toHaveCount(0);
  await expect(page.getByText(`PPID Referensi ${fixture.tag}`)).toHaveCount(0);
  await expectAccessible(page);

  await page.goto("/platform");
  const sandboxRunsBefore = await fixture.admin.from("sandbox_runs").select("id", { count: "exact", head: true }).eq("institution_id", institutionA);
  await page.getByRole("button", { name: `Nonaktifkan Task16 Tenant A ${fixture.tag}` }).click();
  await page.getByRole("button", { name: "Nonaktifkan", exact: true }).click();
  await page.context().clearCookies();
  await login(page, fixture.emails.tenantA);
  await expect(page.getByText("Workspace belum aktif.")).toBeVisible();
  await page.goto(`${base}/sandbox`);
  await expect(page).toHaveURL(/\/login\?error=workspace-blocked/);
  const sandboxRunsAfter = await fixture.admin.from("sandbox_runs").select("id", { count: "exact", head: true }).eq("institution_id", institutionA);
  expect(sandboxRunsAfter.count).toBe(sandboxRunsBefore.count);
  const tenant = await fixture.browserClient(fixture.emails.tenantA);
  const hidden = await tenant.from("agents").select("id").eq("id", agentId);
  expect(hidden.error).toBeNull();
  expect(hidden.data).toEqual([]);
  const persisted = await fixture.admin.from("agents").select("id").eq("id", agentId).single();
  expect(persisted.data?.id).toBe(agentId);

  await page.context().clearCookies();
  await login(page, fixture.emails.platform);
  await page.goto("/platform");
  await page.getByRole("button", { name: `Aktifkan Task16 Tenant A ${fixture.tag}` }).click();
  await page.getByRole("button", { name: "Aktifkan", exact: true }).click();
  await page.context().clearCookies();
  await login(page, fixture.emails.tenantA);
  await expect(page).toHaveURL(new RegExp(base));

  await page.context().clearCookies();
  await login(page, fixture.emails.tenantB);
  await page.goto(`${base}/agent/${agentId}`);
  await expect(page).toHaveURL(/\/login\?error=workspace-blocked/);
  const tenantB = await fixture.browserClient(fixture.emails.tenantB);
  const crossTenant = await tenantB.from("agents").select("id").eq("id", agentId);
  expect(crossTenant.error).toBeNull();
  expect(crossTenant.data).toEqual([]);
  return { base, agentId, institutionA };
}

test.describe("deterministic agent-management acceptance", () => {
  test("desktop executes the full hosted Auth, knowledge, MCP, sandbox, publication and isolation journey", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-chromium");
    await withPlatformFixture((fixture) => completeJourney(page, fixture));
  });

  test("mobile proves content, responsive Sheet navigation, keyboard behavior and accessibility", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile-chromium");
    await withPlatformFixture(async (fixture) => {
    const { base } = await completeJourney(page, fixture);
    await page.context().clearCookies();
    await login(page, fixture.emails.tenantA);
    await expect(page.getByRole("heading", { name: "Ringkasan workspace" })).toBeVisible();
    await expect(page.getByText("Knowledge siap: 3")).toBeVisible();
    await page.getByRole("button", { name: "Buka navigasi" }).focus();
    await expect(page.getByRole("button", { name: "Buka navigasi" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("navigation", { name: "Navigasi workspace" })).toBeVisible();
    await page.getByRole("link", { name: "Knowledge" }).click();
    await expect(page.getByText(`Teks ${fixture.tag}`)).toBeVisible();
    await expect(page.getByText("Siap", { exact: true }).first()).toBeVisible();
    await page.goto(`${base}/sandbox`);
    await chooseOption(page, "Skenario tersimpan", "Jawaban grounded PPID");
    await page.getByRole("button", { name: "Jalankan sandbox" }).click();
    await expect(page.getByRole("heading", { name: "Jawaban agent" })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("Sitasi", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Knowledge" }).click();
    await expect(page.getByText(/Persyaratan resmi layanan PPID/i)).toBeVisible();
    await page.goto(`${base}/versions`);
    await expect(page.getByText("Versi 1", { exact: true })).toBeVisible();
    await expect(page.getByText("Versi 2", { exact: true })).toBeVisible();
    await page.goto(`${base}/audit?action=agent.published`);
    await expect(page.getByText("agent.published").first()).toBeVisible();
    for (const route of ["", "/knowledge", "/sandbox", "/versions", "/audit"]) {
      await page.goto(`${base}${route}`);
      await expectAccessible(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
    });
  });
});
