import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Cookie } from "playwright";

export interface BrowserCookieCheck {
  ok: boolean;
  errors: string[];
  cookies: Array<{
    name: string;
    domain: string;
    path: string;
    secure: boolean;
    httpOnly: boolean;
    sameSite: string;
  }>;
}

function canonicalOrigin(value: string, role: "platform" | "ppid"): string {
  const parsed = new URL(value);
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.port !== "13443"
  ) {
    throw new Error(`URL acceptance wajib HTTPS eksplisit port 13443: ${value}`);
  }
  const expected =
    role === "platform"
      ? /^pr-[1-9][0-9]*\.preview\.localhost$/
      : /^ppid-pr-[1-9][0-9]*\.preview\.localhost$/;
  if (!expected.test(parsed.hostname)) {
    throw new Error(`URL acceptance ${role} wajib memakai hostname preview.localhost: ${value}`);
  }
  return parsed.origin;
}

export function validatePreviewBrowserCookies(
  cookies: readonly Cookie[],
  expectedHostname: string,
): BrowserCookieCheck {
  const errors: string[] = [];
  for (const cookie of cookies) {
    const domain = cookie.domain.toLowerCase();
    if (domain.includes("*") || domain.startsWith(".")) {
      errors.push(`Cookie ${cookie.name} memakai domain wildcard/parent: ${cookie.domain}`);
    }
    if (domain !== expectedHostname) {
      errors.push(`Cookie ${cookie.name} bocor ke host lain: ${cookie.domain}`);
    }
    if (!cookie.secure) errors.push(`Cookie ${cookie.name} tidak Secure`);
    if (!cookie.httpOnly) errors.push(`Cookie ${cookie.name} tidak HttpOnly`);
    if (cookie.sameSite !== "Lax" && cookie.sameSite !== "Strict") {
      errors.push(`Cookie ${cookie.name} SameSite tidak aman: ${cookie.sameSite}`);
    }
    if (cookie.path !== "/") errors.push(`Cookie ${cookie.name} path tidak /`);
  }
  return {
    ok: errors.length === 0,
    errors,
    cookies: cookies.map((cookie) => ({
      name: cookie.name,
      domain: cookie.domain,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
    })),
  };
}

async function checkPage(options: {
  context: BrowserContext;
  url: string;
  expectedOrigin: string;
  label: string;
}): Promise<{ label: string; ok: boolean; status: number; finalOrigin: string; errors: string[] }> {
  const page = await options.context.newPage();
  try {
    const response = await page.goto(options.url, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    const status = response?.status() ?? 0;
    const finalOrigin = new URL(page.url()).origin;
    const errors: string[] = [];
    if (status !== 200) errors.push(`HTTP ${String(status)}`);
    if (finalOrigin !== options.expectedOrigin) {
      errors.push(`Origin akhir ${finalOrigin} bukan ${options.expectedOrigin}`);
    }
    const health = await options.context.request.get(
      new URL("/api/health", options.expectedOrigin).toString(),
    );
    if (!health.ok()) errors.push(`Health HTTP ${String(health.status())}`);
    const cacheControl = health.headers()["cache-control"] ?? "";
    if (!/no-store|no-cache/i.test(cacheControl)) errors.push("Health tidak no-store");
    return { label: options.label, ok: errors.length === 0, status, finalOrigin, errors };
  } finally {
    await page.close();
  }
}

interface FlowCheck {
  name: string;
  ok: boolean;
  errors: string[];
  details?: Record<string, unknown>;
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Variabel ${key} wajib tersedia untuk acceptance browser`);
  }
  return value;
}

async function runPlatformLogin(
  page: Awaited<ReturnType<BrowserContext["newPage"]>>,
  origin: string,
  email: string,
  password: string,
): Promise<FlowCheck> {
  const errors: string[] = [];
  try {
    await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(password);
    const loginResponse = page.waitForResponse(
      (response) =>
        response.url().startsWith(`${origin}/api/auth/login`) &&
        response.request().method() === "POST",
      { timeout: 60_000 },
    );
    await page.locator('button[type="submit"]').click();
    const response = await loginResponse;
    if (!response.ok()) errors.push(`Login Platform HTTP ${String(response.status())}`);
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 60_000 });
    const me = await page.context().request.get(`${origin}/api/auth/session`);
    if (!me.ok()) errors.push(`Session Platform HTTP ${String(me.status())}`);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  return { name: "platform-login", ok: errors.length === 0, errors };
}

async function runPlatformChatAndAttachment(
  page: Awaited<ReturnType<BrowserContext["newPage"]>>,
  origin: string,
): Promise<{
  check: FlowCheck;
  conversationId: string | null;
  servicesCheck: FlowCheck | null;
}> {
  const errors: string[] = [];
  let conversationId: string | null = null;
  let turnBody = "";
  let attachmentId: string | null = null;
  const content = Buffer.from("Lampiran acceptance preview.\n", "utf8");
  try {
    await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const textbox = page.getByRole("textbox").first();
    await textbox.waitFor({ state: "visible", timeout: 60_000 });
    const fileInput = page.locator('[data-testid="hero-attachment-input"]');
    if ((await fileInput.count()) === 0) {
      throw new Error("Input lampiran hero tidak ditemukan");
    }
    const intentPromise = page.waitForResponse(
      (response) =>
        /\/api\/gov-agent\/conversations\/[^/]+\/attachments$/.test(
          new URL(response.url()).pathname,
        ) && response.request().method() === "POST",
      { timeout: 120_000 },
    );
    await fileInput.setInputFiles({
      name: "acceptance.txt",
      mimeType: "text/plain",
      buffer: content,
    });
    const intentResponse = await intentPromise;
    if (intentResponse.status() !== 201) {
      errors.push(`Upload intent HTTP ${String(intentResponse.status())}`);
    }
    const match = /\/conversations\/([^/]+)\/attachments/.exec(
      new URL(intentResponse.url()).pathname,
    );
    conversationId = match?.[1] ?? null;
    const intentBody: unknown = await intentResponse.json();
    if (
      typeof intentBody === "object" &&
      intentBody !== null &&
      "attachmentId" in intentBody &&
      typeof intentBody.attachmentId === "string"
    ) {
      attachmentId = intentBody.attachmentId;
    }
    if (conversationId === null || attachmentId === null) {
      errors.push("Identitas conversation/lampiran tidak diperoleh dari upload intent");
    }
    const contentResponse = page.waitForResponse(
      (response) =>
        /\/attachments\/[^/]+\/content$/.test(new URL(response.url()).pathname) &&
        response.request().method() === "PUT",
      { timeout: 120_000 },
    );
    const uploadPut = await contentResponse;
    if (uploadPut.status() < 200 || uploadPut.status() >= 300) {
      errors.push(`Upload lampiran HTTP ${String(uploadPut.status())}`);
    }
    const putUrl = new URL(uploadPut.url());
    if (putUrl.origin !== origin) errors.push("Upload lampiran keluar dari origin Platform");
    page.on("dialog", (dialog) => {
      void dialog.dismiss();
    });
    const finalizePromise = page.waitForResponse(
      (response) =>
        /\/attachments\/[^/]+\/finalize$/.test(new URL(response.url()).pathname) &&
        response.request().method() === "POST",
      { timeout: 120_000 },
    );
    await finalizePromise;
    const turnResponsePromise = page.waitForResponse(
      (response) =>
        /\/conversations\/[^/]+\/turns$/.test(new URL(response.url()).pathname) &&
        response.request().method() === "POST",
      { timeout: 120_000 },
    );
    await textbox.fill("Ringkas layanan PPID, Dukcapil, dan DPMPTSP yang tersedia.");
    await page.getByRole("button", { name: /kirim pesan/i }).click();
    const turnResponse = await turnResponsePromise;
    if (turnResponse.status() !== 200) {
      errors.push(`Chat stream HTTP ${String(turnResponse.status())}`);
    } else {
      const finished = await turnResponse.finished();
      if (finished !== null) errors.push(`Chat stream gagal: ${finished.message}`);
      turnBody = await turnResponse.text();
      const lines = turnBody
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length < 2) errors.push("Chat stream tidak menghasilkan event bertahap");
      if (!lines.every((line) => line.startsWith("{"))) {
        errors.push("Chat stream bukan NDJSON");
      }
    }
    if (conversationId !== null && attachmentId !== null) {
      const download = await page
        .context()
        .request.get(
          `${origin}/api/gov-agent/conversations/${conversationId}/attachments/${attachmentId}/content`,
        );
      if (download.status() !== 200) {
        errors.push(`Download lampiran HTTP ${String(download.status())}`);
      } else {
        const downloaded = await download.body();
        if (!downloaded.equals(content)) errors.push("Isi lampiran unduhan tidak cocok");
        const cacheControl = download.headers()["cache-control"] ?? "";
        if (!/no-store|no-cache/i.test(cacheControl)) errors.push("Download tidak no-store");
        const disposition = download.headers()["content-disposition"] ?? "";
        if (!/attachment/i.test(disposition))
          errors.push("Download tidak memakai Content-Disposition attachment");
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const check: FlowCheck = {
    name: "platform-chat-stream-dan-lampiran",
    ok: errors.length === 0,
    errors,
    details: { conversationId, attachmentId, streamBytes: turnBody.length },
  };
  let servicesCheck: FlowCheck | null = null;
  if (conversationId !== null) {
    const servicesErrors: string[] = [];
    let serviceCount = 0;
    try {
      const response = await page
        .context()
        .request.get(
          `${origin}/api/gov-agent/conversations/${conversationId}/services?query=layanan`,
        );
      if (response.status() !== 200) {
        servicesErrors.push(`Services HTTP ${String(response.status())}`);
      } else {
        const body: unknown = await response.json();
        if (
          typeof body === "object" &&
          body !== null &&
          "items" in body &&
          Array.isArray(body.items)
        ) {
          serviceCount = body.items.length;
        }
      }
    } catch (error) {
      servicesErrors.push(error instanceof Error ? error.message : String(error));
    }
    servicesCheck = {
      name: "platform-layanan-instansi",
      ok: servicesErrors.length === 0,
      errors: servicesErrors,
      details: { serviceCount },
    };
  }
  return { check, conversationId, servicesCheck };
}

async function runPpidFlow(
  context: BrowserContext,
  origin: string,
  username: string,
  password: string,
): Promise<FlowCheck> {
  const errors: string[] = [];
  const page = await context.newPage();
  try {
    await page.goto(`${origin}/admin/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.locator("#admin-username").fill(username);
    await page.locator("#admin-password").fill(password);
    const loginResponsePromise = page.waitForResponse(
      (response) =>
        response.url().includes("/api/auth/login") && response.request().method() === "POST",
      { timeout: 60_000 },
    );
    await page.getByRole("button", { name: /masuk/i }).click();
    const loginResponse = await loginResponsePromise;
    if (!loginResponse.ok()) errors.push(`Login PPID HTTP ${String(loginResponse.status())}`);
    await page.waitForURL((url) => url.pathname.startsWith("/admin"), { timeout: 60_000 });
    const me = await context.request.get(`${origin}/api/auth/me`);
    if (!me.ok()) errors.push(`Me PPID HTTP ${String(me.status())}`);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    await page.close();
  }
  return { name: "ppid-login-dan-sesi", ok: errors.length === 0, errors };
}

async function main(): Promise<void> {
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("Harness browser acceptance preview tidak boleh dijalankan di production");
  }
  const args = process.argv.slice(2);
  let platformUrl: string | null = null;
  let ppidUrl: string | null = null;
  let reportPath: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--platform-url") platformUrl = args[++index] ?? null;
    else if (arg === "--ppid-url") ppidUrl = args[++index] ?? null;
    else if (arg === "--report") reportPath = args[++index] ?? null;
    else throw new Error(`Argumen tidak dikenal: ${String(arg)}`);
  }
  if (platformUrl === null || ppidUrl === null) {
    throw new Error("--platform-url dan --ppid-url wajib diberikan");
  }
  if (reportPath !== null && !path.isAbsolute(reportPath)) {
    throw new Error("--report wajib path absolut");
  }
  const platformOrigin = canonicalOrigin(platformUrl, "platform");
  const ppidOrigin = canonicalOrigin(ppidUrl, "ppid");
  if (platformOrigin === ppidOrigin) throw new Error("Origin Platform dan PPID wajib berbeda");
  if (
    new URL(platformOrigin).hostname.replace(/^pr-/, "") !==
    new URL(ppidOrigin).hostname.replace(/^ppid-pr-/, "")
  ) {
    throw new Error("URL Platform dan PPID wajib untuk nomor PR yang sama");
  }
  const reviewEmail = requireEnv(process.env, "GEMASTIK_PREVIEW_REVIEW_EMAIL");
  const reviewPassword = requireEnv(process.env, "GEMASTIK_PREVIEW_REVIEW_PASSWORD");
  const ppidUsername = requireEnv(process.env, "GEMASTIK_PREVIEW_PPID_USERNAME");
  const ppidPassword = requireEnv(process.env, "GEMASTIK_PREVIEW_PPID_PASSWORD");
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ ignoreHTTPSErrors: false });
    const platform = await checkPage({
      context,
      url: platformUrl,
      expectedOrigin: platformOrigin,
      label: "platform",
    });
    const ppid = await checkPage({
      context,
      url: ppidUrl,
      expectedOrigin: ppidOrigin,
      label: "ppid",
    });
    const platformPage = await context.newPage();
    let platformLogin: FlowCheck;
    let platformChat: FlowCheck;
    let instantServices: FlowCheck | null;
    try {
      platformLogin = await runPlatformLogin(
        platformPage,
        platformOrigin,
        reviewEmail,
        reviewPassword,
      );
      const flow = await runPlatformChatAndAttachment(platformPage, platformOrigin);
      platformChat = flow.check;
      instantServices = flow.servicesCheck;
    } finally {
      await platformPage.close();
    }
    const ppidFlow = await runPpidFlow(context, ppidOrigin, ppidUsername, ppidPassword);
    const platformCookies = validatePreviewBrowserCookies(
      await context.cookies(platformOrigin),
      new URL(platformOrigin).hostname,
    );
    const ppidCookies = validatePreviewBrowserCookies(
      await context.cookies(ppidOrigin),
      new URL(ppidOrigin).hostname,
    );
    const flows = [
      platformLogin,
      platformChat,
      ppidFlow,
      ...(instantServices ? [instantServices] : []),
    ];
    const passed =
      platform.ok &&
      ppid.ok &&
      platformCookies.ok &&
      ppidCookies.ok &&
      platform.finalOrigin === platformOrigin &&
      ppid.finalOrigin === ppidOrigin &&
      flows.every((flow) => flow.ok);
    const report = {
      schemaVersion: 1,
      kind: "pr-preview-browser-acceptance",
      generatedAt: new Date().toISOString(),
      passed,
      platform,
      ppid,
      flows,
      cookies: { platform: platformCookies, ppid: ppidCookies },
      tlsVerification: "system-trust",
      accessPath: "ssh-loopback-unix-socket",
    };
    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (reportPath !== null) writeFileSync(reportPath, text, "utf8");
    process.stdout.write(text);
    if (!passed) process.exitCode = 1;
  } finally {
    if (browser !== null) await browser.close();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    process.stderr.write(
      `[acceptance-pr-preview-browser] ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
