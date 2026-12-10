import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, integrationHeaders, type TestApp } from "./helpers";

let context: TestApp;

beforeAll(async () => {
  context = await createTestApp();
});

afterAll(async () => {
  await context.close();
});

describe("Dukcapil service catalog", () => {
  it("contains the three MVP services in contract order", async () => {
    const response = await request(context.app.getHttpServer())
      .get("/integration/v1/services")
      .set(integrationHeaders());

    expect(response.status).toBe(200);
    expect(response.body.map((item: { code: string }) => item.code)).toEqual([
      "birth_certificate",
      "e_ktp",
      "migration",
    ]);
  });

  it("reports missing fields and documents for an incomplete draft", async () => {
    const response = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate/validate")
      .set(integrationHeaders())
      .send({ payload: { full_name: "Sari" }, documents: [] });

    expect(response.status).toBe(200);
    expect(response.body.valid).toBe(false);
    expect(response.body.missing_fields).toContain("nik");
    expect(response.body.missing_documents).toContain("birth_statement");
  });

  it("rejects an invalid NIK without creating an application", async () => {
    const response = await request(context.app.getHttpServer())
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
    expect(response.body.valid).toBe(false);
    expect(response.body.issues.some((issue: string) => issue.includes("nik"))).toBe(true);
  });

  it("serves requirements from the owned service catalog", async () => {
    const response = await request(context.app.getHttpServer())
      .get("/integration/v1/services/birth_certificate/requirements")
      .set(integrationHeaders());

    expect(response.status).toBe(200);
    expect(response.body.code).toBe("birth_certificate");
    expect(response.body.documents[0].field_key).toBe("birth_statement");
    expect(response.body.documents[0].required).toBe(true);
  });

  it("requires the integration token and hides retired public endpoints", async () => {
    const server = context.app.getHttpServer();
    expect((await request(server).get("/integration/v1/services")).status).toBe(401);
    expect(
      (
        await request(server)
          .get("/integration/v1/services/birth_certificate/requirements")
          .set("X-Integration-Token", "wrong")
      ).status,
    ).toBe(401);
    expect((await request(server).get("/api/services")).status).toBe(404);
    expect((await request(server).get("/api/services/birth_certificate/requirements")).status).toBe(
      404,
    );
    expect((await request(server).post("/api/public/status").send({})).status).toBe(404);
    expect((await request(server).get("/api/officer/applications")).status).toBe(404);
  });
});
