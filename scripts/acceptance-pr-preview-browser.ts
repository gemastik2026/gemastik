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

function canonicalOrigin(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error(`URL acceptance wajib HTTPS eksplisit: ${value}`);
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

function accessHeaders(env: NodeJS.ProcessEnv): Record<string, string> {
  const headers: Record<string, string> = {};
  const clientId = env["CLOUDFLARE_ACCESS_CLIENT_ID"];
  const clientSecret = env["CLOUDFLARE_ACCESS_CLIENT_SECRET"];
  if (clientId && clientSecret) {
    headers["CF-Access-Client-Id"] = clientId;
    headers["CF-Access-Client-Secret"] = clientSecret;
  }
  return headers;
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
  const platformOrigin = canonicalOrigin(platformUrl);
  const ppidOrigin = canonicalOrigin(ppidUrl);
  if (platformOrigin === ppidOrigin) throw new Error("Origin Platform dan PPID wajib berbeda");
  const headers = accessHeaders(process.env);
  if (Object.keys(headers).length === 0) {
    throw new Error(
      "Kredensial service Cloudflare Access wajib tersedia untuk acceptance browser terisolasi",
    );
  }
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ extraHTTPHeaders: headers });
    const platform = await checkPage({
      context,
      url: platformUrl,
      expectedOrigin: platformOrigin,
      label: "platform",
    });
    const platformCookies = validatePreviewBrowserCookies(
      await context.cookies(platformOrigin),
      new URL(platformOrigin).hostname,
    );
    const ppid = await checkPage({
      context,
      url: ppidUrl,
      expectedOrigin: ppidOrigin,
      label: "ppid",
    });
    const ppidCookies = validatePreviewBrowserCookies(
      await context.cookies(ppidOrigin),
      new URL(ppidOrigin).hostname,
    );
    const passed =
      platform.ok &&
      ppid.ok &&
      platformCookies.ok &&
      ppidCookies.ok &&
      platform.finalOrigin === platformOrigin &&
      ppid.finalOrigin === ppidOrigin;
    const report = {
      schemaVersion: 1,
      kind: "pr-preview-browser-acceptance",
      generatedAt: new Date().toISOString(),
      passed,
      platform,
      ppid,
      cookies: { platform: platformCookies, ppid: ppidCookies },
      accessTokenForwarded: false,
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
