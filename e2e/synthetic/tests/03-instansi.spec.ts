import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, request, test } from "playwright/test";
import { config, isRecord, isUnknownArray, responseJson } from "../helpers/harness.ts";
import { documentPayload, PNG_BYTES, syntheticNik, syntheticPdf } from "../fixtures.ts";

async function connectMcp(
  url: string,
  token: string,
): Promise<{
  client: Client;
  close: () => Promise<void>;
}> {
  const client = new Client({ name: "e2e-synthetic", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport, { timeout: 20_000 });
  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
    },
  };
}

function toolData(
  result: { structuredContent?: unknown; isError?: boolean | undefined; content?: unknown },
  label: string,
): Record<string, unknown> {
  const structured = result.structuredContent;
  if (!isRecord(structured) || structured["success"] !== true) {
    throw new Error(`${label}: respons tool tidak sukses`);
  }
  if (result.isError === true) throw new Error(`${label}: tool error`);
  const data = structured["data"];
  if (!isRecord(data)) throw new Error(`${label}: data tool bukan objek`);
  return data;
}

async function adminContext(baseUrl: string, username: string, password: string) {
  const context = await request.newContext({ baseURL: baseUrl });
  const login = await context.post("/api/auth/login", {
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    data: JSON.stringify({ username, password }),
  });
  expect(login.ok(), `login admin ${baseUrl} gagal ${String(login.status())}`).toBeTruthy();
  return context;
}

test("Dukcapil dan DPMPTSP memvalidasi formulir, menerima pengajuan, menampilkan status, dan lampiran dapat dibuka", async () => {
  test.setTimeout(180_000);
  const cfg = config();
  const dukcapil = await connectMcp(cfg.dukcapilMcpUrl, cfg.dukcapilMcpToken);
  const dpmptsp = await connectMcp(cfg.dpmptspMcpUrl, cfg.dpmptspMcpToken);
  const dukcapilAdmin = await adminContext(
    cfg.dukcapilApiUrl,
    cfg.dukcapilAdmin.username,
    cfg.dukcapilAdmin.password,
  );
  const dpmptspAdmin = await adminContext(
    cfg.dpmptspApiUrl,
    cfg.dpmptspAdmin.username,
    cfg.dpmptspAdmin.password,
  );
  try {
    const emptyDukcapil = toolData(
      await dukcapil.client.callTool({
        name: "dukcapil.validate_e_ktp",
        arguments: { payload: {}, documents: [] },
      }),
      "dukcapil validate kosong",
    );
    expect(emptyDukcapil["valid"]).toBe(false);
    expect(isUnknownArray(emptyDukcapil["missing_fields"])).toBeTruthy();

    const nik = syntheticNik(cfg.runId);
    const dukKey = randomUUID();
    const dukPayload = {
      full_name: `Ayu Sintetis ${cfg.runId}`,
      nik,
      family_card_number: `3515${nik.slice(4)}`,
      address: "Jalan Sintetis Nomor 8, Bojonegoro",
      reason: "new",
    };
    const dukDocuments = [documentPayload("family_card", PNG_BYTES, "image/png")];
    const dukValid = toolData(
      await dukcapil.client.callTool({
        name: "dukcapil.validate_e_ktp",
        arguments: { payload: dukPayload, documents: dukDocuments },
      }),
      "dukcapil validate valid",
    );
    expect(dukValid["valid"]).toBe(true);
    const dukArgs = {
      payload: dukPayload,
      documents: dukDocuments,
      idempotency_key: dukKey,
    };
    const dukFirst = toolData(
      await dukcapil.client.callTool({
        name: "dukcapil.submit_e_ktp",
        arguments: dukArgs,
      }),
      "dukcapil submit",
    );
    const dukSecond = toolData(
      await dukcapil.client.callTool({
        name: "dukcapil.submit_e_ktp",
        arguments: dukArgs,
      }),
      "dukcapil submit duplikat",
    );
    expect(dukSecond["ticket_number"]).toBe(dukFirst["ticket_number"]);
    const dukTicketValue = dukFirst["ticket_number"];
    if (typeof dukTicketValue !== "string") throw new Error("Nomor tiket Dukcapil tidak valid");
    const dukTicket = dukTicketValue;
    const dukStatus = toolData(
      await dukcapil.client.callTool({
        name: "dukcapil.get_application_status",
        arguments: { ticket_number: dukTicket },
      }),
      "dukcapil status",
    );
    const dukItems: unknown[] = isUnknownArray(dukStatus["items"]) ? dukStatus["items"] : [];
    expect(dukItems.length).toBe(1);
    const dukItem = dukItems[0];
    if (!isRecord(dukItem)) throw new Error("Item status Dukcapil tidak valid");
    expect(dukItem["ticket_number"]).toBe(dukTicket);
    expect(dukItem["status"]).toBe("submitted");

    const dukDetail = await dukcapilAdmin.get(
      `/api/admin/applications/${encodeURIComponent(dukTicket)}`,
    );
    expect(dukDetail.ok(), "detail admin Dukcapil gagal").toBeTruthy();
    const dukDetailRaw: unknown = await responseJson(dukDetail);
    if (!isRecord(dukDetailRaw)) throw new Error("Detail Dukcapil bukan objek");
    const dukAdminDocuments: unknown[] = isUnknownArray(dukDetailRaw["documents"])
      ? dukDetailRaw["documents"]
      : [];
    const dukDocument = dukAdminDocuments.find(isRecord);
    const dukDocumentId =
      dukDocument && typeof dukDocument["document_id"] === "string"
        ? dukDocument["document_id"]
        : "";
    expect(dukDocumentId).not.toBe("");
    const dukDownload = await dukcapilAdmin.get(
      `/api/admin/applications/${encodeURIComponent(dukTicket)}/documents/${encodeURIComponent(dukDocumentId)}`,
    );
    expect(dukDownload.status(), "admin Dukcapil gagal mengunduh lampiran").toBe(200);
    expect(dukDownload.headers()["content-type"] ?? "").toContain("image/png");
    expect(Buffer.from(await dukDownload.body()).equals(PNG_BYTES)).toBeTruthy();

    const emptyDpm = toolData(
      await dpmptsp.client.callTool({
        name: "dpmptsp.validate_research_clearance",
        arguments: { payload: {}, documents: [] },
      }),
      "dpmptsp validate kosong",
    );
    expect(emptyDpm["valid"]).toBe(false);
    expect(isUnknownArray(emptyDpm["missing_fields"])).toBeTruthy();
    const dpmNik = syntheticNik(cfg.runId);
    const pdf = syntheticPdf(`Surat penelitian sintetis ${cfg.runId}.`);
    const dpmPayload = {
      applicant_name: `Budi Sintetis ${cfg.runId}`,
      applicant_type: "individual",
      project_title: `Pelayanan publik sintetis ${cfg.runId}`,
      location: "Bojonegoro",
      start_date: "2026-01-10",
      end_date: "2026-02-10",
      nik: dpmNik,
    };
    const dpmDocuments = [
      documentPayload("research_letter", pdf, "application/pdf"),
      documentPayload("proposal", pdf, "application/pdf"),
    ];
    const dpmValid = toolData(
      await dpmptsp.client.callTool({
        name: "dpmptsp.validate_research_clearance",
        arguments: { payload: dpmPayload, documents: dpmDocuments },
      }),
      "dpmptsp validate valid",
    );
    expect(dpmValid["valid"]).toBe(true);
    const dpmKey = randomUUID();
    const dpmArgs = {
      payload: dpmPayload,
      documents: dpmDocuments,
      idempotency_key: dpmKey,
    };
    const dpmFirst = toolData(
      await dpmptsp.client.callTool({
        name: "dpmptsp.submit_research_clearance",
        arguments: dpmArgs,
      }),
      "dpmptsp submit",
    );
    const dpmSecond = toolData(
      await dpmptsp.client.callTool({
        name: "dpmptsp.submit_research_clearance",
        arguments: dpmArgs,
      }),
      "dpmptsp submit duplikat",
    );
    expect(dpmSecond["ticket_number"]).toBe(dpmFirst["ticket_number"]);
    const dpmTicketValue = dpmFirst["ticket_number"];
    if (typeof dpmTicketValue !== "string") throw new Error("Nomor tiket DPMPTSP tidak valid");
    const dpmTicket = dpmTicketValue;
    const dpmStatus = toolData(
      await dpmptsp.client.callTool({
        name: "dpmptsp.get_application_status",
        arguments: { ticket_number: dpmTicket },
      }),
      "dpmptsp status",
    );
    const dpmItems: unknown[] = isUnknownArray(dpmStatus["items"]) ? dpmStatus["items"] : [];
    expect(dpmItems.length).toBe(1);
    const dpmItem = dpmItems[0];
    if (!isRecord(dpmItem)) throw new Error("Item status DPMPTSP tidak valid");
    expect(dpmItem["ticket_number"]).toBe(dpmTicket);
    expect(dpmItem["status"]).toBe("submitted");

    const dpmDetail = await dpmptspAdmin.get(
      `/api/admin/applications/${encodeURIComponent(dpmTicket)}`,
    );
    expect(dpmDetail.ok(), "detail admin DPMPTSP gagal").toBeTruthy();
    const dpmDetailRaw: unknown = await responseJson(dpmDetail);
    if (!isRecord(dpmDetailRaw)) throw new Error("Detail DPMPTSP bukan objek");
    const dpmAdminDocuments: unknown[] = isUnknownArray(dpmDetailRaw["documents"])
      ? dpmDetailRaw["documents"]
      : [];
    const dpmDocument = dpmAdminDocuments.find(isRecord);
    const dpmDocumentId =
      dpmDocument && typeof dpmDocument["document_id"] === "string"
        ? dpmDocument["document_id"]
        : "";
    expect(dpmDocumentId).not.toBe("");
    const dpmDownload = await dpmptspAdmin.get(
      `/api/admin/applications/${encodeURIComponent(dpmTicket)}/documents/${encodeURIComponent(dpmDocumentId)}`,
    );
    expect(dpmDownload.status(), "admin DPMPTSP gagal mengunduh lampiran").toBe(200);
    expect(dpmDownload.headers()["content-type"] ?? "").toContain("application/pdf");
    expect(Buffer.from(await dpmDownload.body()).equals(pdf)).toBeTruthy();
  } finally {
    await dukcapil.close();
    await dpmptsp.close();
    await dukcapilAdmin.dispose();
    await dpmptspAdmin.dispose();
  }
});
