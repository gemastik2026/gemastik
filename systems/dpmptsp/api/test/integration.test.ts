import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, firstRecord, recordArrayOf, textOf } from "./helpers";
import {
  INTEGRATION,
  closeTestApp,
  createTestApp,
  requestWithDocumentContent,
  validHealthWorkerRequest,
  validResearchRequest,
  type TestContext,
} from "./helpers";

async function filesIn(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("DPMPTSP integration API", () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await closeTestApp(context);
  });

  it("submits idempotently without a verification code", async () => {
    const headers = {
      ...INTEGRATION,
      "Idempotency-Key": "44444444-4444-4444-8444-444444444444",
    };
    const requestBody = validResearchRequest();
    const first = await context.agent
      .post("/integration/v1/research_clearance")
      .set(headers)
      .send(requestBody);
    const second = await context.agent
      .post("/integration/v1/research_clearance")
      .set(headers)
      .send(requestBody);

    expect(first.status).toBe(200);
    expect(bodyOf(first)["status"]).toBe("submitted");
    expect(bodyOf(first)["ticket_number"]).toMatch(/^DPM-\d{4}-[A-F0-9]{8}$/);
    expect(bodyOf(first)["verification_code"]).toBeUndefined();
    expect(second.status).toBe(200);
    expect(bodyOf(second)).toEqual({
      status: "duplicate",
      ticket_number: bodyOf(first)["ticket_number"],
    });
  });

  it("reconciles a submitted request by idempotency key", async () => {
    const headers = { ...INTEGRATION, "Idempotency-Key": "reconcile-key-0001" };
    const submitted = await context.agent
      .post("/integration/v1/research_clearance")
      .set(headers)
      .send(validResearchRequest());
    expect(submitted.status).toBe(200);

    const found = await context.agent
      .post("/integration/v1/research_clearance/reconcile")
      .set(INTEGRATION)
      .send({ idempotency_key: "reconcile-key-0001" });
    expect(found.status).toBe(200);
    expect(bodyOf(found)).toMatchObject({
      found: true,
      ticket_number: bodyOf(submitted)["ticket_number"],
    });

    const missing = await context.agent
      .post("/integration/v1/research_clearance/reconcile")
      .set(INTEGRATION)
      .send({ idempotency_key: "reconcile-key-missing" });
    expect(missing.status).toBe(200);
    expect(bodyOf(missing)["found"]).toBe(false);
  });

  it("persists document bytes and rejects a checksum mismatch", async () => {
    const { requestBody, rawByFilename } = requestWithDocumentContent();
    const submitted = await context.agent
      .post("/integration/v1/research_clearance")
      .set({ ...INTEGRATION, "Idempotency-Key": "document-content-0001" })
      .send(requestBody);

    expect(submitted.status).toBe(200);
    const files = await filesIn(context.documentsPath);
    expect(files).toHaveLength(Object.keys(rawByFilename).length);
    const stored = await Promise.all(files.map((file) => readFile(file)));
    expect(stored.map((value) => value.toString()).sort()).toEqual(
      Object.values(rawByFilename)
        .map((value) => value.toString())
        .sort(),
    );

    const invalid = requestWithDocumentContent().requestBody;
    const invalidDocument = invalid.documents[0];
    if (!invalidDocument) throw new Error("Dokumen tidak tersedia");
    Object.assign(invalidDocument, { sha256: "0".repeat(64) });
    const rejected = await context.agent
      .post("/integration/v1/research_clearance")
      .set({ ...INTEGRATION, "Idempotency-Key": "document-content-0002" })
      .send(invalid);
    expect(rejected.status).toBe(422);
    expect(bodyOf(rejected)["detail"]).toBe("Berkas tidak valid");
  });

  it("accepts document payloads larger than the Express default limit", async () => {
    const requestBody = validResearchRequest();
    requestBody.documents.forEach((document, index) => {
      const raw = Buffer.alloc(150 * 1024, index + 1);
      Object.assign(document, {
        size_bytes: raw.length,
        data: raw.toString("base64"),
        sha256: createHash("sha256").update(raw).digest("hex"),
      });
    });
    const submitted = await context.agent
      .post("/integration/v1/research_clearance")
      .set({ ...INTEGRATION, "Idempotency-Key": "large-body-0001" })
      .send(requestBody);
    expect(submitted.status).toBe(200);
    expect(bodyOf(submitted)["status"]).toBe("submitted");
  });

  it("does not write document bytes twice for a duplicate submission", async () => {
    const { requestBody } = requestWithDocumentContent();
    const headers = { ...INTEGRATION, "Idempotency-Key": "document-duplicate-0001" };
    expect(
      (
        await context.agent
          .post("/integration/v1/research_clearance")
          .set(headers)
          .send(requestBody)
      ).status,
    ).toBe(200);
    const firstFiles = await filesIn(context.documentsPath);
    expect(
      (
        await context.agent
          .post("/integration/v1/research_clearance")
          .set(headers)
          .send(requestBody)
      ).status,
    ).toBe(200);
    expect(await filesIn(context.documentsPath)).toHaveLength(firstFiles.length);
  });

  it("returns status by ticket while masking the private payload", async () => {
    const created = await context.agent
      .post("/integration/v1/research_clearance")
      .set({ ...INTEGRATION, "Idempotency-Key": "status-ticket-0001" })
      .send(validResearchRequest());
    const response = await context.agent
      .post("/integration/v1/status")
      .set(INTEGRATION)
      .send({ ticket_number: bodyOf(created)["ticket_number"] });

    expect(response.status).toBe(200);
    expect(bodyOf(response)).toMatchObject({
      page: 1,
      page_size: 1,
      total_items: 1,
      total_pages: 1,
    });
    const firstItem = firstRecord(bodyOf(response)["items"]);
    expect(firstItem["status"]).toBe("submitted");
    expect(firstItem["applicant"]).toBe("K***");
    expect(response.text).not.toContain("project_title");
    expect(response.text).not.toContain("nik");
  });

  it("paginates stored NIK history and rejects ambiguous identifiers", async () => {
    const tickets: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const requestBody = validHealthWorkerRequest();
      requestBody.payload.applicant_name = `Nakes ${String(index)}`;
      const result = await context.agent
        .post("/integration/v1/health_worker_permit")
        .set({
          ...INTEGRATION,
          "Idempotency-Key": `health-history-${String(index).padStart(2, "0")}`,
        })
        .send(requestBody);
      expect(result.status).toBe(200);
      tickets.push(textOf(bodyOf(result)["ticket_number"]));
    }

    const firstPage = await context.agent
      .post("/integration/v1/status")
      .set(INTEGRATION)
      .send({ nik: "3507010203040506", page: 1, page_size: 3 });
    const secondPage = await context.agent
      .post("/integration/v1/status")
      .set(INTEGRATION)
      .send({ nik: "3507010203040506", page: 2, page_size: 3 });

    expect(firstPage.status).toBe(200);
    expect(bodyOf(firstPage)["total_items"]).toBe(6);
    expect(bodyOf(firstPage)["total_pages"]).toBe(2);
    expect(recordArrayOf(bodyOf(firstPage)["items"]).map((item) => item["ticket_number"])).toEqual(
      tickets.slice(3).reverse(),
    );
    expect(recordArrayOf(bodyOf(secondPage)["items"]).map((item) => item["ticket_number"])).toEqual(
      tickets.slice(0, 3).reverse(),
    );
    expect(recordArrayOf(bodyOf(firstPage)["items"]).every((item) => !("nik" in item))).toBe(true);

    const both = await context.agent
      .post("/integration/v1/status")
      .set(INTEGRATION)
      .send({ ticket_number: "DPM-UNKNOWN", nik: "3507010203040506" });
    const legacy = await context.agent
      .post("/integration/v1/status")
      .set(INTEGRATION)
      .send({ ticket_number: "DPM-UNKNOWN", verification_code: "legacy" });
    expect(both.status).toBe(422);
    expect(legacy.status).toBe(422);
  });

  it("requires the integration token for catalog, status, and submissions", async () => {
    expect((await context.agent.get("/integration/v1/services")).status).toBe(401);
    expect(
      (await context.agent.get("/integration/v1/services/research_clearance/requirements")).status,
    ).toBe(401);
    expect(
      (await context.agent.post("/integration/v1/status").send({ ticket_number: "DPM-UNKNOWN" }))
        .status,
    ).toBe(401);
    expect(
      (
        await context.agent
          .post("/api/public/applications/research_clearance")
          .send(validResearchRequest())
      ).status,
    ).toBe(404);
  });
});
