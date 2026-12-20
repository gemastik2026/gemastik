import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseStoredDocuments } from "../src/applications/applications.service";
import {
  arrayOf,
  bodyOf,
  createTestApp,
  firstRecord,
  httpServer,
  integrationHeaders,
  recordArrayOf,
  textOf,
  type TestApp,
} from "./helpers";

let context: TestApp;

beforeAll(async () => {
  context = await createTestApp();
});

afterAll(async () => {
  await context.close();
});

function server() {
  return httpServer(context.app);
}

describe("Dukcapil service catalog", () => {
  it("contains the three MVP services in contract order", async () => {
    const response = await request(server())
      .get("/integration/v1/services")
      .set(integrationHeaders());

    expect(response.status).toBe(200);
    expect(recordArrayOf(response.body).map((item) => item["code"])).toEqual([
      "birth_certificate",
      "e_ktp",
      "migration",
    ]);
  });

  it("reports missing fields and documents for an incomplete draft", async () => {
    const response = await request(server())
      .post("/integration/v1/birth_certificate/validate")
      .set(integrationHeaders())
      .send({ payload: { full_name: "Sari" }, documents: [] });

    expect(response.status).toBe(200);
    const body = bodyOf(response);
    expect(body["valid"]).toBe(false);
    expect(body["missing_fields"]).toContain("nik");
    expect(body["missing_documents"]).toContain("birth_statement");
  });

  it("rejects an invalid NIK without creating an application", async () => {
    const response = await request(server())
      .post("/integration/v1/birth_certificate/validate")
      .set(integrationHeaders())
      .send({
        payload: {
          full_name: "Sari Wijaya",
          nik: "123",
          birth_date: "2020-01-02",
          birth_place: "Bojonegoro",
          father_name: "Budi Wijaya",
          mother_name: "Rina Wijaya",
        },
        documents: [],
      });

    expect(response.status).toBe(200);
    const body = bodyOf(response);
    expect(body["valid"]).toBe(false);
    expect(arrayOf(body["issues"]).some((issue) => textOf(issue).includes("nik"))).toBe(true);
  });

  it("serves requirements from the owned service catalog", async () => {
    const response = await request(server())
      .get("/integration/v1/services/birth_certificate/requirements")
      .set(integrationHeaders());

    expect(response.status).toBe(200);
    const body = bodyOf(response);
    expect(body["code"]).toBe("birth_certificate");
    const document = firstRecord(body["documents"]);
    expect(document["field_key"]).toBe("birth_statement");
    expect(document["required"]).toBe(true);
  });

  it("requires the integration token and hides retired public endpoints", async () => {
    const http = server();
    expect((await request(http).get("/integration/v1/services")).status).toBe(401);
    expect(
      (
        await request(http)
          .get("/integration/v1/services/birth_certificate/requirements")
          .set("X-Integration-Token", "wrong")
      ).status,
    ).toBe(401);
    expect((await request(http).get("/api/services")).status).toBe(404);
    expect((await request(http).get("/api/services/birth_certificate/requirements")).status).toBe(
      404,
    );
    expect((await request(http).post("/api/public/status").send({})).status).toBe(404);
    expect((await request(http).get("/api/officer/applications")).status).toBe(404);
  });
});

describe("Dukcapil stored document parsing", () => {
  const currentDocument = {
    field_key: "birth_statement",
    filename: "surat-lahir.pdf",
    mime_type: "application/pdf",
    size_bytes: 1200,
    document_id: "document-current",
    storage_key: "application/document-current",
    sha256: "a".repeat(64),
  };
  const legacyDocument = {
    field_key: "family_card",
    filename: "kk-lama.png",
    mime_type: "image/png",
    size_bytes: 900,
  };

  it("keeps valid current and legacy documents in a mixed stored list", () => {
    const raw = JSON.stringify([
      currentDocument,
      { field_key: "rusak", filename: 42 },
      legacyDocument,
      null,
    ]);

    expect(parseStoredDocuments(raw)).toEqual([currentDocument, legacyDocument]);
  });

  it("returns an empty list for malformed or non-array stored documents", () => {
    expect(parseStoredDocuments("not-json")).toEqual([]);
    expect(parseStoredDocuments(JSON.stringify({ field_key: "birth_statement" }))).toEqual([]);
  });
});
