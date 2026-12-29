import { randomUUID } from "node:crypto";
import { expect, request, test } from "playwright/test";
import { config, isRecord, readState, responseJson } from "../helpers/harness.ts";

function assertSyntheticLoopback(): void {
  if (process.env["E2E_SYNTHETIC_EXTERNAL"] === "1") return;
  const cfg = config();
  const urls = [
    cfg.platformWebUrl,
    cfg.platformApiUrl,
    cfg.ppidWebUrl,
    cfg.ppidApiUrl,
    cfg.ppidMcpUrl,
    cfg.dukcapilApiUrl,
    cfg.dukcapilMcpUrl,
    cfg.dpmptspApiUrl,
    cfg.dpmptspMcpUrl,
    cfg.mockAiUrl,
  ].filter((value) => value.length > 0);
  for (const value of urls) {
    const host = new URL(value).hostname;
    expect(
      ["127.0.0.1", "localhost"].includes(host),
      `URL non-loopback ditolak: ${value}`,
    ).toBeTruthy();
  }
  expect(["127.0.0.1", "localhost"]).toContain(cfg.database.host);
}

async function mcpUnauthorizedStatus(url: string, token: string): Promise<number> {
  const context = await request.newContext();
  try {
    const response = await context.post(`${url}/mcp`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      data: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "e2e-access", version: "1.0.0" },
        },
      }),
    });
    return response.status();
  } finally {
    await context.dispose();
  }
}

test("akses: token salah, lintas instansi, dan dokumen tanpa hak ditolak tanpa mutasi produksi", async () => {
  test.setTimeout(180_000);
  assertSyntheticLoopback();
  const cfg = config();
  const state = readState();

  const wrongTokenStatuses = await Promise.all([
    mcpUnauthorizedStatus(cfg.ppidMcpUrl, "token-salah-sintetis"),
    mcpUnauthorizedStatus(cfg.dukcapilMcpUrl, "token-salah-sintetis"),
    mcpUnauthorizedStatus(cfg.dpmptspMcpUrl, "token-salah-sintetis"),
    mcpUnauthorizedStatus(cfg.ppidMcpUrl, cfg.dukcapilMcpToken),
    mcpUnauthorizedStatus(cfg.dukcapilMcpUrl, cfg.dpmptspMcpToken),
    mcpUnauthorizedStatus(cfg.dpmptspMcpUrl, cfg.ppidMcpToken),
  ]);
  for (const status of wrongTokenStatuses) {
    expect([401, 403], `status autentikasi MCP tidak ditolak: ${String(status)}`).toContain(status);
  }

  const adminContext = await request.newContext({ baseURL: cfg.platformApiUrl });
  const institutionAdminContext = await request.newContext({ baseURL: cfg.platformApiUrl });
  const anonymousContext = await request.newContext({ baseURL: cfg.platformWebUrl });
  try {
    const adminLogin = await adminContext.post("/api/auth/login", {
      headers: { Origin: cfg.platformWebUrl, "Content-Type": "application/json" },
      data: JSON.stringify({
        email: cfg.platformAdmin.email,
        password: cfg.platformAdmin.password,
      }),
    });
    expect(adminLogin.ok(), "login admin platform gagal").toBeTruthy();
    const dukcapilInstitution = state.institutions["dukcapil"];
    if (!dukcapilInstitution) throw new Error("Instansi Dukcapil belum tersedia di state");
    const createMember = await adminContext.post(
      `/api/platform/institutions/${dukcapilInstitution.id}/members`,
      {
        headers: { Origin: cfg.platformWebUrl, "Content-Type": "application/json" },
        data: JSON.stringify({
          displayName: cfg.institutionAdmin.displayName,
          email: cfg.institutionAdmin.email,
          password: cfg.institutionAdmin.password,
        }),
      },
    );
    expect([201, 409], `pembuatan admin instansi gagal ${String(createMember.status())}`).toContain(
      createMember.status(),
    );
    const memberLogin = await institutionAdminContext.post("/api/auth/login", {
      headers: { Origin: cfg.platformWebUrl, "Content-Type": "application/json" },
      data: JSON.stringify({
        email: cfg.institutionAdmin.email,
        password: cfg.institutionAdmin.password,
      }),
    });
    expect(memberLogin.ok(), "login admin instansi gagal").toBeTruthy();
    const memberSession = await institutionAdminContext.get("/api/auth/session", {
      headers: { Origin: cfg.platformWebUrl },
    });
    expect(memberSession.ok()).toBeTruthy();
    const sessionRaw = await responseJson(memberSession);
    expect(isRecord(sessionRaw)).toBeTruthy();

    const crossWorkspace = await institutionAdminContext.get("/api/workspaces/ppid/knowledge", {
      headers: { Origin: cfg.platformWebUrl },
    });
    expect([403, 404]).toContain(crossWorkspace.status());

    const sourceId = state.ppidSourceId ?? state.firecrawlSourceId ?? "";
    expect(sourceId).not.toBe("");
    const crossSource = await institutionAdminContext.get(
      `/api/workspaces/dukcapil/knowledge/${sourceId}`,
      { headers: { Origin: cfg.platformWebUrl } },
    );
    expect([403, 404]).toContain(crossSource.status());
    const crossOriginal = await institutionAdminContext.get(
      `/api/workspaces/dukcapil/knowledge/${sourceId}/original`,
      { headers: { Origin: cfg.platformWebUrl } },
    );
    expect([403, 404]).toContain(crossOriginal.status());
    const crossPublish = await institutionAdminContext.post(
      `/api/workspaces/dukcapil/knowledge/${sourceId}/publish`,
      {
        headers: {
          Origin: cfg.platformWebUrl,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        data: "{}",
      },
    );
    expect([403, 404]).toContain(crossPublish.status());

    const anonymousPlatformKnowledge = await anonymousContext.get("/api/platform/knowledge", {
      headers: { Origin: cfg.platformWebUrl },
    });
    expect(anonymousPlatformKnowledge.status()).toBe(401);
    const anonymousOriginal = await anonymousContext.get(
      `/api/platform/knowledge/${sourceId}/original`,
      { headers: { Origin: cfg.platformWebUrl } },
    );
    expect([401, 404]).toContain(anonymousOriginal.status());
    const anonymousPpidDownload = await anonymousContext.get(
      `${cfg.ppidWebUrl}/api/admin/berkas/1/download`,
    );
    expect(anonymousPpidDownload.status()).toBe(401);
    const dukcapilAnonymousDocument = await anonymousContext.get(
      `${cfg.dukcapilApiUrl}/api/admin/applications/DKP-TIDAK-ADA/documents/tidak-ada`,
    );
    expect([401, 404]).toContain(dukcapilAnonymousDocument.status());

    const sourceCheck = await adminContext.get(`/api/platform/knowledge/${sourceId}`, {
      headers: { Origin: cfg.platformWebUrl },
    });
    expect(sourceCheck.ok()).toBeTruthy();
    const sourceRaw = await responseJson(sourceCheck);
    if (!isRecord(sourceRaw)) throw new Error("Detail sumber platform tidak valid");
    expect(typeof sourceRaw["activeRevisionId"]).toBe("string");
  } finally {
    await adminContext.dispose();
    await institutionAdminContext.dispose();
    await anonymousContext.dispose();
  }
});
