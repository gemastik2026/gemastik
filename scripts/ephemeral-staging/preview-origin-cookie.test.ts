import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadPreviewContract } from "./preview-contract.ts";
import { buildPreviewEnvironment } from "./preview-access.ts";
import { verifyPreviewOriginCookieEnv } from "./preview-origin-cookie.ts";

const CONTRACT = loadPreviewContract(
  fileURLToPath(
    new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
  ),
);

function previewEnv(): Record<string, string> {
  return buildPreviewEnvironment({
    contract: CONTRACT,
    repository: "gemastik2026/gemastik",
    prNumber: 142,
    sessionId: 7,
    generation: 3,
    candidateSha: "a".repeat(40),
    platformHostname: "pr-142.preview.localhost",
    ppidHostname: "ppid-pr-142.preview.localhost",
    tokenFactory: () => "sintetis-token-uji",
  }).env;
}

void test("environment preview memenuhi pemisahan origin, cookie host-only, dan iframe MCP", () => {
  const result = verifyPreviewOriginCookieEnv({
    env: previewEnv(),
    platformUrl: "https://pr-142.preview.localhost:13443",
    ppidUrl: "https://ppid-pr-142.preview.localhost:13443",
  });
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.ok(result.checks.includes("cookie-platform-dan-ppid-host-only"));
  assert.ok(result.checks.includes("mcp-internal-allowlist-sempit"));
});

void test("verifier menolak domain cookie liar, wildcard CORS, iframe asing, dan loopback", () => {
  const base = previewEnv();
  const cases: Array<[RegExp, Record<string, string | undefined>]> = [
    [/COOKIE_DOMAIN PPID/, { ...base, COOKIE_DOMAIN: ".preview.localhost" }],
    [/COOKIE_SAMESITE/, { ...base, COOKIE_SAMESITE: "lax" }],
    [/COOKIE_SECURE/, { ...base, COOKIE_SECURE: "false" }],
    [/__Host-/, { ...base, SESSION_COOKIE_NAME: "session" }],
    [/CORS_ORIGINS/, { ...base, CORS_ORIGINS: "https://*.example.com" }],
    [/MCP_IFRAME_ORIGINS/, { ...base, MCP_IFRAME_ORIGINS: "https://evil.example.com" }],
    [/DUKCAPIL_COOKIE_DOMAIN/, { ...base, DUKCAPIL_COOKIE_DOMAIN: ".preview.localhost" }],
    [/APP_URL/, { ...base, APP_URL: "https://pr-142.preview.localhost:80" }],
    [
      /MCP_INTERNAL_ALLOWED_ENDPOINTS|di luar kebijakan/,
      {
        ...base,
        MCP_INTERNAL_ALLOWED_ENDPOINTS: "http://host.docker.internal:8001/mcp",
      },
    ],
  ];
  for (const [pattern, env] of cases) {
    const result = verifyPreviewOriginCookieEnv({
      env,
      platformUrl: "https://pr-142.preview.localhost:13443",
      ppidUrl: "https://ppid-pr-142.preview.localhost:13443",
    });
    assert.equal(result.ok, false);
    assert.ok(
      result.errors.some((error) => pattern.test(error)),
      `Tidak menemukan error ${String(pattern)} pada: ${result.errors.join("; ")}`,
    );
  }
});
