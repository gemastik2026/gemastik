export interface PreviewOriginCookieInput {
  env: Record<string, string | undefined>;
  platformUrl: string;
  ppidUrl: string;
}

export interface PreviewOriginCookieResult {
  ok: boolean;
  checks: string[];
  errors: string[];
}

function canonicalOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function csvOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function isHostOnlyCookieDomain(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

export function verifyPreviewOriginCookieEnv(
  input: PreviewOriginCookieInput,
): PreviewOriginCookieResult {
  const errors: string[] = [];
  const checks: string[] = [];
  const env = input.env;
  const platformUrl = canonicalOrigin(input.platformUrl);
  const ppidUrl = canonicalOrigin(input.ppidUrl);
  if (platformUrl === null || ppidUrl === null || platformUrl === ppidUrl) {
    return {
      ok: false,
      checks: [],
      errors: ["URL preview Platform dan PPID wajib HTTPS, eksplisit, dan berbeda"],
    };
  }
  for (const value of [platformUrl, ppidUrl]) {
    const parsed = new URL(value);
    if (
      parsed.port !== "13443" ||
      !parsed.hostname.endsWith(".preview.localhost") ||
      parsed.hostname.split(".").length !== 3
    ) {
      return {
        ok: false,
        checks: [],
        errors: ["URL preview wajib memakai hostname pr-*.preview.localhost port 13443"],
      };
    }
  }
  if (
    !/^pr-[1-9][0-9]*\.preview\.localhost$/.test(new URL(platformUrl).hostname) ||
    !/^ppid-pr-[1-9][0-9]*\.preview\.localhost$/.test(new URL(ppidUrl).hostname) ||
    new URL(platformUrl).hostname.replace(/^pr-/, "") !==
      new URL(ppidUrl).hostname.replace(/^ppid-pr-/, "")
  ) {
    return {
      ok: false,
      checks: [],
      errors: ["Hostname Platform dan PPID wajib satu PR yang sama"],
    };
  }
  checks.push("origin-platform-dan-ppid-terpisah");
  if (env["APP_URL"] !== platformUrl) errors.push("APP_URL harus sama dengan URL Platform preview");
  if (env["PPID_APP_URL"] !== ppidUrl)
    errors.push("PPID_APP_URL harus sama dengan URL PPID preview");
  if (env["TRUSTED_ORIGIN"] !== platformUrl) {
    errors.push("TRUSTED_ORIGIN Platform harus menunjuk hostname Platform preview");
  }
  if (env["AUTH_CALLBACK_URL"] !== `${platformUrl}/api/auth/callback`) {
    errors.push("AUTH_CALLBACK_URL harus menunjuk callback hostname Platform");
  }
  if (env["ATTACHMENT_BASE_URL"] !== `${platformUrl}/api/attachments`) {
    errors.push("ATTACHMENT_BASE_URL harus menunjuk origin Platform");
  }
  if (env["ATTACHMENT_PUBLIC_URL"] !== `${platformUrl}/api/attachments`) {
    errors.push("ATTACHMENT_PUBLIC_URL harus menunjuk origin Platform");
  }
  checks.push("app-url-callback-dan-lampiran-satu-origin");

  const cors = csvOrigins(env["CORS_ORIGINS"]);
  if (cors.length === 0 || cors.some((origin) => canonicalOrigin(origin) === null)) {
    errors.push("CORS_ORIGINS wajib berisi origin HTTPS eksplisit");
  } else {
    if (cors.some((origin) => origin.includes("*")))
      errors.push("CORS_ORIGINS tidak boleh memakai wildcard");
    if (!cors.includes(ppidUrl)) errors.push("CORS_ORIGINS wajib memuat origin PPID preview");
    if (cors.some((origin) => origin === platformUrl)) {
      errors.push("CORS_ORIGINS PPID tidak boleh mencampur origin Platform");
    }
  }
  checks.push("cors-origin-eksplisit");

  if (env["MCP_IFRAME_ORIGINS"] !== platformUrl) {
    errors.push("MCP_IFRAME_ORIGINS harus sama persis dengan origin Platform preview");
  }
  if (env["MCP_IFRAME_ALLOWED_ORIGINS"] !== platformUrl) {
    errors.push("MCP_IFRAME_ALLOWED_ORIGINS harus sama persis dengan origin Platform preview");
  }
  for (const key of [
    "PPID_MCP_ALLOWED_ORIGINS",
    "DUKCAPIL_MCP_ALLOWED_ORIGINS",
    "DPMPTSP_MCP_ALLOWED_ORIGINS",
  ]) {
    if (env[key] !== platformUrl) {
      errors.push(`${key} harus dibatasi ke origin Platform preview`);
    }
  }
  checks.push("iframe-dan-mcp-origin-dibatasi");

  if (env["COOKIE_SECURE"] !== "true") errors.push("COOKIE_SECURE wajib true untuk preview HTTPS");
  if (env["COOKIE_SAMESITE"] !== "strict") {
    errors.push("COOKIE_SAMESITE PPID wajib strict untuk preview");
  }
  if (!isHostOnlyCookieDomain(env["COOKIE_DOMAIN"])) {
    errors.push("COOKIE_DOMAIN PPID wajib kosong agar cookie host-only");
  }
  for (const key of ["SESSION_COOKIE_NAME", "CITIZEN_COOKIE_NAME"]) {
    const name = env[key];
    if (!name || !name.startsWith("__Host-")) {
      errors.push(`${key} harus memakai prefix __Host- untuk cookie host-only`);
    }
  }
  checks.push("cookie-platform-dan-ppid-host-only");

  for (const prefix of ["DUKCAPIL", "DPMPTSP"]) {
    if (env[`${prefix}_COOKIE_SECURE`] !== "true") {
      errors.push(`${prefix}_COOKIE_SECURE wajib true`);
    }
    if (!isHostOnlyCookieDomain(env[`${prefix}_COOKIE_DOMAIN`])) {
      errors.push(`${prefix}_COOKIE_DOMAIN wajib kosong agar cookie host-only`);
    }
    const origins = csvOrigins(env[`${prefix}_ADMIN_ORIGINS`]);
    if (origins.length === 0 || origins.some((origin) => canonicalOrigin(origin) === null)) {
      errors.push(`${prefix}_ADMIN_ORIGINS wajib origin HTTPS eksplisit`);
    } else if (!origins.includes(platformUrl) || origins.some((origin) => origin.includes("*"))) {
      errors.push(`${prefix}_ADMIN_ORIGINS wajib dibatasi ke origin Platform tanpa wildcard`);
    }
  }
  checks.push("cookie-dan-origin-layanan-instansi");

  for (const key of ["APP_URL", "PPID_APP_URL", "MCP_IFRAME_ORIGINS"]) {
    const value = env[key] ?? "";
    if (!/\.preview\.localhost:13443$/i.test(value)) {
      errors.push(`${key} wajib memakai hostname preview.localhost port 13443`);
    }
  }
  checks.push("hostname-lokal-tunnel-ssh");

  const internal = csvOrigins(env["MCP_INTERNAL_ALLOWED_ENDPOINTS"]);
  if (internal.length === 0) {
    errors.push("MCP_INTERNAL_ALLOWED_ENDPOINTS wajib diisi untuk layanan internal preview");
  }
  for (const endpoint of internal) {
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      errors.push(`Endpoint MCP internal tidak valid: ${endpoint}`);
      continue;
    }
    if (
      parsed.protocol !== "http:" ||
      parsed.pathname !== "/mcp" ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(parsed.hostname) ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "host.docker.internal" ||
      !parsed.port
    ) {
      errors.push(`Endpoint MCP internal di luar kebijakan: ${endpoint}`);
    }
  }
  checks.push("mcp-internal-allowlist-sempit");

  return { ok: errors.length === 0, checks, errors };
}
