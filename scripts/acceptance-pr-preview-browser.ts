import { writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Cookie, Page } from "playwright";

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

interface BrowserGetResult {
  status: number;
  url: string;
  contentType: string;
  cacheControl: string;
  disposition: string;
  bodyBase64: string;
}

interface TurnCapture {
  requested: boolean;
  completed: boolean;
  status: number;
  contentType: string;
  error: string;
  events: number;
  bytes: number;
  requestBody: string;
  sessionSeen: boolean;
  sessionId: string;
  tokenChars: number;
  doneReceived: boolean;
  doneMessageId: string;
  errorEvent: string;
  eofBeforeDone: boolean;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseJsonBody(bodyBase64: string): unknown {
  const text = Buffer.from(bodyBase64, "base64").toString("utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function browserGet(
  page: Page,
  target: string,
  timeoutMs = 30_000,
): Promise<BrowserGetResult> {
  return page.evaluate(
    async ({ url, timeout }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, timeout);
      try {
        const response = await fetch(url, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        });
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = "";
        for (const byte of bytes) {
          binary += String.fromCharCode(byte);
        }
        return {
          status: response.status,
          url: response.url,
          contentType: response.headers.get("content-type") ?? "",
          cacheControl: response.headers.get("cache-control") ?? "",
          disposition: response.headers.get("content-disposition") ?? "",
          bodyBase64: btoa(binary),
        };
      } finally {
        clearTimeout(timer);
      }
    },
    { url: target, timeout: timeoutMs },
  );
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
    try {
      const health = await browserGet(page, "/api/health");
      if (health.status !== 200) errors.push(`Health HTTP ${String(health.status)}`);
      const body = parseJsonBody(health.bodyBase64);
      if (!isRecord(body) || body["status"] !== "ok") {
        errors.push("Health body tidak berstatus ok");
      }
      if (!/no-store|no-cache/i.test(health.cacheControl)) errors.push("Health tidak no-store");
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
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
  page: Page,
  origin: string,
  email: string,
  password: string,
): Promise<FlowCheck> {
  const errors: string[] = [];
  let sessionEmail: string | null = null;
  try {
    await page.goto(`${origin}/login`, { waitUntil: "networkidle", timeout: 60_000 });
    if (new URL(page.url()).origin !== origin) {
      throw new Error("Halaman login Platform keluar dari origin preview");
    }
    await page.locator("#email").fill(email);
    await page.locator("#password").fill(password);
    const redirected = page.waitForURL(
      (url) => url.origin === origin && url.pathname.startsWith("/platform"),
      { timeout: 60_000 },
    );
    await page.locator('button[type="submit"]').click();
    await redirected;
    const session = await browserGet(page, "/api/auth/session");
    if (session.status !== 200) {
      errors.push(`Session Platform HTTP ${String(session.status)}`);
    } else {
      const body = parseJsonBody(session.bodyBase64);
      if (!isRecord(body) || !isRecord(body["user"])) {
        errors.push("Session Platform bukan objek user yang valid");
      } else {
        const user = body["user"];
        if (typeof user["email"] !== "string") {
          errors.push("Session Platform tidak memuat email");
        } else {
          sessionEmail = user["email"];
          if (user["email"].toLowerCase() !== email.toLowerCase()) {
            errors.push("Email session Platform tidak cocok");
          }
        }
        if (user["globalRole"] !== "platform_admin") {
          errors.push("Session Platform bukan platform_admin");
        }
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  return {
    name: "platform-login",
    ok: errors.length === 0,
    errors,
    details: { sessionEmail },
  };
}

async function installTurnCapture(page: Page, conversationId: string): Promise<void> {
  await page.evaluate((conversation) => {
    sessionStorage.removeItem("gemastikAcceptanceTurn");
    sessionStorage.removeItem("gemastikAcceptanceTurnDone");
    const state = {
      requested: false,
      completed: false,
      status: 0,
      contentType: "",
      error: "",
      events: 0,
      bytes: 0,
      requestBody: "",
      sessionSeen: false,
      sessionId: "",
      tokenChars: 0,
      doneReceived: false,
      doneMessageId: "",
      errorEvent: "",
      eofBeforeDone: false,
    };
    const persist = (): void => {
      sessionStorage.setItem("gemastikAcceptanceTurn", JSON.stringify(state));
    };
    const finish = (): void => {
      state.completed = true;
      sessionStorage.setItem("gemastikAcceptanceTurnDone", "1");
      persist();
    };
    persist();
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const requestUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const requestMethod = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const parsedUrl = new URL(requestUrl, window.location.href);
      const isTurn =
        requestMethod === "POST" &&
        parsedUrl.origin === window.location.origin &&
        parsedUrl.pathname === `/api/gov-agent/conversations/${conversation}/turns`;
      if (!isTurn) return originalFetch(input, init);
      try {
        if (typeof init?.body === "string") {
          state.requestBody = init.body;
        } else if (input instanceof Request) {
          state.requestBody = await input.clone().text();
        }
      } catch {
        state.error = "gagal membaca body permintaan turn";
      }
      const response = await originalFetch(input, init);
      state.requested = true;
      state.status = response.status;
      state.contentType = response.headers.get("content-type") ?? "";
      persist();
      if (response.status !== 200) {
        finish();
        return response;
      }
      const reader = response.clone().body?.getReader();
      if (!reader) {
        state.error = "stream respons turn kosong";
        finish();
        return response;
      }
      void (async () => {
        const decoder = new TextDecoder();
        let buffer = "";
        let bytes = 0;
        let failed = false;
        const consume = (line: string): boolean => {
          let parsedLine: unknown;
          try {
            parsedLine = JSON.parse(line);
          } catch {
            state.error = "JSON stream turn tidak valid";
            return false;
          }
          if (
            typeof parsedLine !== "object" ||
            parsedLine === null ||
            !("type" in parsedLine) ||
            typeof parsedLine.type !== "string"
          ) {
            state.error = "event stream turn tidak dikenal";
            return false;
          }
          state.events += 1;
          if (parsedLine.type === "session") {
            state.sessionSeen = true;
            if ("conversationId" in parsedLine && typeof parsedLine.conversationId === "string") {
              state.sessionId = parsedLine.conversationId;
            }
          } else if (parsedLine.type === "token") {
            if ("delta" in parsedLine && typeof parsedLine.delta === "string") {
              state.tokenChars += parsedLine.delta.length;
            }
          } else if (parsedLine.type === "error") {
            state.errorEvent =
              "code" in parsedLine && typeof parsedLine.code === "string"
                ? parsedLine.code
                : "ERROR";
          } else if (parsedLine.type === "done") {
            state.doneReceived = true;
            state.doneMessageId =
              "messageId" in parsedLine && typeof parsedLine.messageId === "string"
                ? parsedLine.messageId
                : "";
          }
          return true;
        };
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) {
              buffer += decoder.decode();
              if (buffer.trim().length > 0) consume(buffer.trim());
              break;
            }
            bytes += chunk.value.byteLength;
            if (bytes > 4 * 1024 * 1024) {
              state.error = "stream turn melebihi batas 4 MiB";
              break;
            }
            buffer += decoder.decode(chunk.value, { stream: true });
            let newline = buffer.indexOf("\n");
            while (newline >= 0) {
              const line = buffer.slice(0, newline).trim();
              buffer = buffer.slice(newline + 1);
              if (line.length > 0 && !consume(line)) {
                failed = true;
                break;
              }
              newline = buffer.indexOf("\n");
            }
            if (failed) break;
          }
        } catch (error) {
          state.error = error instanceof Error ? error.message : String(error);
        } finally {
          await reader.cancel().catch(() => undefined);
          state.bytes = bytes;
          if (!state.doneReceived && state.error === "") state.eofBeforeDone = true;
          finish();
        }
      })();
      return response;
    };
  }, conversationId);
}

async function readTurnCapture(page: Page): Promise<TurnCapture | null> {
  const raw = await page.evaluate(() => sessionStorage.getItem("gemastikAcceptanceTurn"));
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const result: TurnCapture = {
    requested: parsed["requested"] === true,
    completed: parsed["completed"] === true,
    status: typeof parsed["status"] === "number" ? parsed["status"] : 0,
    contentType: typeof parsed["contentType"] === "string" ? parsed["contentType"] : "",
    error: typeof parsed["error"] === "string" ? parsed["error"] : "",
    events: typeof parsed["events"] === "number" ? parsed["events"] : 0,
    bytes: typeof parsed["bytes"] === "number" ? parsed["bytes"] : 0,
    requestBody: typeof parsed["requestBody"] === "string" ? parsed["requestBody"] : "",
    sessionSeen: parsed["sessionSeen"] === true,
    sessionId: typeof parsed["sessionId"] === "string" ? parsed["sessionId"] : "",
    tokenChars: typeof parsed["tokenChars"] === "number" ? parsed["tokenChars"] : 0,
    doneReceived: parsed["doneReceived"] === true,
    doneMessageId: typeof parsed["doneMessageId"] === "string" ? parsed["doneMessageId"] : "",
    errorEvent: typeof parsed["errorEvent"] === "string" ? parsed["errorEvent"] : "",
    eofBeforeDone: parsed["eofBeforeDone"] === true,
  };
  return result;
}

async function runPlatformChatAndAttachment(
  page: Page,
  origin: string,
): Promise<{
  check: FlowCheck;
  conversationId: string | null;
  servicesCheck: FlowCheck | null;
}> {
  const errors: string[] = [];
  let conversationId: string | null = null;
  let attachmentId: string | null = null;
  let streamDetails: Record<string, unknown> = {};
  const content = Buffer.from("Lampiran acceptance preview.\n", "utf8");
  try {
    await page.goto(origin, { waitUntil: "networkidle", timeout: 60_000 });
    const textbox = page.getByRole("textbox").first();
    await textbox.waitFor({ state: "visible", timeout: 60_000 });
    const fileInput = page.locator('[data-testid="hero-attachment-input"]');
    if ((await fileInput.count()) === 0) {
      throw new Error("Input lampiran hero tidak ditemukan");
    }
    const pathMatches = (responseUrl: string, pattern: RegExp): boolean => {
      try {
        const parsed = new URL(responseUrl);
        return parsed.origin === origin && pattern.test(parsed.pathname);
      } catch {
        return false;
      }
    };
    const intentPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathMatches(response.url(), /\/api\/gov-agent\/conversations\/[^/]+\/attachments$/),
      { timeout: 120_000 },
    );
    const putPromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        pathMatches(
          response.url(),
          /\/api\/gov-agent\/conversations\/[^/]+\/attachments\/[^/]+\/content$/,
        ),
      { timeout: 120_000 },
    );
    const finalizePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        pathMatches(
          response.url(),
          /\/api\/gov-agent\/conversations\/[^/]+\/attachments\/[^/]+\/finalize$/,
        ),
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
      isRecord(intentBody) &&
      typeof intentBody["attachmentId"] === "string" &&
      intentBody["attachmentId"].length > 0
    ) {
      attachmentId = intentBody["attachmentId"];
    }
    if (conversationId === null || attachmentId === null) {
      errors.push("Identitas conversation/lampiran tidak diperoleh dari upload intent");
    }
    const putResponse = await putPromise;
    if (putResponse.status() < 200 || putResponse.status() >= 300) {
      errors.push(`Upload lampiran HTTP ${String(putResponse.status())}`);
    }
    if (
      attachmentId !== null &&
      !new URL(putResponse.url()).pathname.endsWith(`/${attachmentId}/content`)
    ) {
      errors.push("Upload lampiran tidak memakai attachmentId dari intent");
    }
    const finalizeResponse = await finalizePromise;
    if (finalizeResponse.status() < 200 || finalizeResponse.status() >= 300) {
      errors.push(`Finalize lampiran HTTP ${String(finalizeResponse.status())}`);
    }
    if (
      attachmentId !== null &&
      !new URL(finalizeResponse.url()).pathname.endsWith(`/${attachmentId}/finalize`)
    ) {
      errors.push("Finalize lampiran tidak memakai attachmentId dari intent");
    }
    const dialog = page.locator(".gov-agent-dialog");
    await dialog.waitFor({ state: "visible", timeout: 60_000 });
    await dialog.locator('[data-testid="attachment-list"]').waitFor({
      state: "visible",
      timeout: 60_000,
    });
    const composer = dialog.getByRole("textbox", {
      name: "Ketik pertanyaan Anda",
      exact: true,
    });
    await composer.waitFor({ state: "visible", timeout: 60_000 });
    if ((await dialog.locator(".attachment-card--failed").count()) > 0) {
      errors.push("Lampiran gagal diproses");
    }
    await dialog
      .getByText(/Siap(?: dibaca dan)? dikirim/)
      .first()
      .waitFor({ timeout: 60_000 });
    await composer.fill("Ringkas layanan PPID, Dukcapil, dan DPMPTSP yang tersedia.");
    if (conversationId === null) {
      throw new Error("Conversation ID tidak tersedia untuk verifikasi stream");
    }
    await installTurnCapture(page, conversationId);
    const previousAssistantMessages = await dialog
      .locator('[data-testid="gov-agent-message"]')
      .count();
    await dialog.getByRole("button", { name: "Kirim pesan", exact: true }).click();
    await page.waitForFunction(
      () => sessionStorage.getItem("gemastikAcceptanceTurnDone") === "1",
      undefined,
      { timeout: 180_000 },
    );
    const capture = await readTurnCapture(page);
    if (capture === null) {
      errors.push("Status stream turn tidak tersedia");
    } else {
      if (!capture.requested) errors.push("POST /turns tidak terdeteksi");
      if (capture.status !== 200) errors.push(`Chat stream HTTP ${String(capture.status)}`);
      if (!capture.contentType.toLowerCase().includes("application/x-ndjson")) {
        errors.push(`Content-Type stream tidak NDJSON: ${capture.contentType}`);
      }
      if (capture.error.length > 0) errors.push(`Chat stream gagal: ${capture.error}`);
      if (capture.eofBeforeDone) errors.push("Chat stream berakhir sebelum event done");
      if (capture.errorEvent.length > 0) {
        errors.push(`Chat stream memuat event error: ${capture.errorEvent}`);
      }
      if (!capture.sessionSeen || capture.sessionId !== conversationId) {
        errors.push("Event session stream tidak cocok dengan conversationId");
      }
      if (capture.tokenChars === 0) errors.push("Chat stream tidak menghasilkan token");
      if (!capture.doneReceived) errors.push("Event done tidak diterima");
      if (attachmentId !== null && !capture.requestBody.includes(attachmentId)) {
        errors.push("Payload turn tidak membawa lampiran yang diunggah");
      }
      streamDetails = {
        status: capture.status,
        contentType: capture.contentType,
        events: capture.events,
        streamBytes: capture.bytes,
        tokenChars: capture.tokenChars,
        doneMessageId: capture.doneMessageId,
      };
    }
    await dialog
      .getByRole("button", { name: "Hentikan jawaban", exact: true })
      .waitFor({ state: "hidden", timeout: 60_000 });
    await page.waitForFunction(
      (previous) =>
        document.querySelectorAll('.gov-agent-dialog [data-testid="gov-agent-message"]').length >
        previous,
      previousAssistantMessages,
      { timeout: 60_000 },
    );
    const lastMessage = dialog.locator('[data-testid="gov-agent-message"]').last();
    const messageText = (await lastMessage.locator('[data-testid="message-text"]').innerText())
      .replace(/\s+/g, " ")
      .trim();
    if (messageText.length === 0) errors.push("Pesan asisten kosong setelah stream selesai");
    if (attachmentId !== null) {
      const download = await browserGet(
        page,
        `/api/gov-agent/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachmentId)}/content`,
      );
      if (download.status !== 200) {
        errors.push(`Download lampiran HTTP ${String(download.status)}`);
      } else {
        const downloaded = Buffer.from(download.bodyBase64, "base64");
        if (!downloaded.equals(content)) errors.push("Isi lampiran unduhan tidak cocok");
        if (!/no-store|no-cache/i.test(download.cacheControl)) {
          errors.push("Download tidak no-store");
        }
        if (!/attachment/i.test(download.disposition)) {
          errors.push("Download tidak memakai Content-Disposition attachment");
        }
      }
    }
    await page.evaluate(() => {
      sessionStorage.removeItem("gemastikAcceptanceTurn");
      sessionStorage.removeItem("gemastikAcceptanceTurnDone");
    });
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  const check: FlowCheck = {
    name: "platform-chat-stream-dan-lampiran",
    ok: errors.length === 0,
    errors,
    details: {
      conversationId,
      attachmentId,
      ...streamDetails,
    },
  };
  let servicesCheck: FlowCheck | null = null;
  if (conversationId !== null) {
    const servicesErrors: string[] = [];
    let serviceCount = 0;
    try {
      const response = await browserGet(
        page,
        `/api/gov-agent/conversations/${encodeURIComponent(conversationId)}/services?query=layanan`,
      );
      if (response.status !== 200) {
        servicesErrors.push(`Services HTTP ${String(response.status)}`);
      } else {
        const body = parseJsonBody(response.bodyBase64);
        if (!isUnknownArray(body)) {
          servicesErrors.push("Services bukan array");
        } else {
          serviceCount = body.length;
          for (const item of body) {
            if (
              !isRecord(item) ||
              typeof item["id"] !== "string" ||
              typeof item["name"] !== "string" ||
              typeof item["institution"] !== "string"
            ) {
              servicesErrors.push("Item layanan tidak memuat id, name, dan institution");
              break;
            }
          }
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
  let currentUsername: string | null = null;
  const page = await context.newPage();
  try {
    const response = await page.goto(`${origin}/admin/login`, {
      waitUntil: "networkidle",
      timeout: 60_000,
    });
    if ((response?.status() ?? 0) !== 200) {
      errors.push(`Halaman login PPID HTTP ${String(response?.status() ?? 0)}`);
    }
    if (new URL(page.url()).origin !== origin) {
      throw new Error("Halaman login PPID keluar dari origin preview");
    }
    await page.locator("#admin-username").fill(username);
    await page.locator("#admin-password").fill(password);
    const loginResponsePromise = page.waitForResponse(
      (loginResponse) => {
        try {
          const parsed = new URL(loginResponse.url());
          return (
            parsed.origin === origin &&
            parsed.pathname === "/api/auth/login" &&
            loginResponse.request().method() === "POST"
          );
        } catch {
          return false;
        }
      },
      { timeout: 60_000 },
    );
    const navPromise = page.waitForURL(
      (url) => url.origin === origin && url.pathname === "/admin",
      { timeout: 60_000 },
    );
    await page.getByRole("button", { name: /masuk/i }).click();
    const loginResponse = await loginResponsePromise;
    if (!loginResponse.ok()) {
      errors.push(`Login PPID HTTP ${String(loginResponse.status())}`);
    }
    await navPromise;
    const me = await browserGet(page, "/api/auth/me");
    if (me.status !== 200) {
      errors.push(`Me PPID HTTP ${String(me.status)}`);
    } else {
      const body = parseJsonBody(me.bodyBase64);
      if (!isRecord(body) || typeof body["username"] !== "string") {
        errors.push("Me PPID bukan objek user yang valid");
      } else {
        currentUsername = body["username"];
        if (body["username"] !== username) {
          errors.push("Username session PPID tidak cocok");
        }
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    await page.close();
  }
  return {
    name: "ppid-login-dan-sesi",
    ok: errors.length === 0,
    errors,
    details: { username: currentUsername },
  };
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
  const prMatch = /^pr-([1-9][0-9]*)\.preview\.localhost$/.exec(new URL(platformOrigin).hostname);
  if (!prMatch?.[1]) throw new Error("Nomor PR preview tidak dapat dibaca dari hostname");
  const prNumber = prMatch[1];
  const reviewEmail = requireEnv(process.env, "GEMASTIK_PREVIEW_REVIEW_EMAIL");
  const reviewPassword = requireEnv(process.env, "GEMASTIK_PREVIEW_REVIEW_PASSWORD");
  const ppidUsername = requireEnv(process.env, "GEMASTIK_PREVIEW_PPID_USERNAME");
  const ppidPassword = requireEnv(process.env, "GEMASTIK_PREVIEW_PPID_PASSWORD");
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      headless: true,
      args: ["--host-resolver-rules=MAP *.preview.localhost 127.0.0.1"],
    });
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
    const sessionCookiePattern = new RegExp(`^__Host-preview_pr_${prNumber}_[0-9]+_session$`);
    if (!platformCookies.cookies.some((cookie) => sessionCookiePattern.test(cookie.name))) {
      platformCookies.errors.push("Cookie sesi Platform unik preview tidak ditemukan");
      platformCookies.ok = false;
    }
    if (platformCookies.cookies.some((cookie) => cookie.name === "access_token")) {
      platformCookies.errors.push("Cookie PPID access_token bocor ke Platform");
      platformCookies.ok = false;
    }
    if (!ppidCookies.cookies.some((cookie) => cookie.name === "access_token")) {
      ppidCookies.errors.push("Cookie PPID access_token tidak ditemukan");
      ppidCookies.ok = false;
    }
    if (ppidCookies.cookies.some((cookie) => sessionCookiePattern.test(cookie.name))) {
      ppidCookies.errors.push("Cookie sesi Platform bocor ke PPID");
      ppidCookies.ok = false;
    }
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
